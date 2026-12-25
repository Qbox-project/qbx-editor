<p align="center">
  <img src="images/icon.png" alt="Qbox duck logo" width="112" height="112">
</p>

<h1 align="center">Qbox Lua</h1>

<p align="center">CfxLua language tools for FiveM resource development.</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=Qbox.qbx-lua">Install from VS Code Marketplace</a>
  · <a href="https://github.com/Qbox-project/qbx-editor/releases">Release notes</a>
  · <a href="https://github.com/Qbox-project/qbx-editor/issues">Report an issue</a>
</p>

Write Lua resources with native completion, diagnostics, formatting and navigation
in one extension. Qbox Lua understands CfxLua syntax and reads `fxmanifest.lua` to
track client, server and shared scripts, resource dependencies, exports and events.

The language server is included. You can work on a single resource or an entire
`resources` folder, without installing Rust or a separate language server.

<p align="center">
  <a href="https://youtu.be/n_x_N1LN3cc">
    <img src="docs/images/demo-video.jpg" alt="Watch the Qbox Lua demo video on YouTube" width="720">
  </a>
</p>

## Built for resource development

| Feature | What it helps you do |
| --- | --- |
| Completion and hover | Look up FiveM natives, runtime globals, exports and LuaCATS types as you write. |
| Control and flag IDs | Hover a native's numeric control or ped configuration flag argument for its documented name and reference. |
| FiveM reference tab | Search natives, controls, ped flags, blips, markers and vehicle, ped and weapon models; read documentation and insert Lua calls, IDs or hashes. |
| Diagnostics and quick fixes | Find Lua mistakes, missing manifest imports and event/export mismatches in the Problems panel. |
| Client/server context | Catch calls used on the wrong side and see the current file's side in the status bar. |
| Navigation and rename | Follow definitions and references across your workspace and rename supported symbols. |
| Formatting | Format Lua with shared project settings in `qbxlint.toml`. |
| SQL highlighting | Read oxmysql queries, queries passed to your own `---@param query sql` functions and strings marked `---@language sql` with SQL colors. |
| Syntax and editor hints | Read CfxLua backtick hashes, LuaCATS annotations, semantic highlighting, signature help and parameter hints. |
| Annotation typing | Press Enter after a `---@param` line to start the next one with `---@`; Enter on a bare `---@` clears it. Typing a letter after `---@` lists the tags, previewing the rest of the selected one in gray; Tab accepts it. |
| Framework callbacks | Complete QB-Core/ESX callback names, find server handlers and see payload hints from local Lua code. |
| Snippet browser | Preview and insert Lua recipes, manifest templates, and personal or workspace snippets. |
| Resource wizard | Preview and create a new resource from a plain Lua, ox_lib or Qbox starter. |
| Resource Details | Inspect file counts, events, exports and resource dependencies in an editor tab. |
| [SQL query checker](docs/sql-query-checker.md) | Check literal database queries against workspace schemas and migrations, and jump to a table or column definition. |
| [Convar Explorer](docs/convar-explorer.md) | Follow a Lua convar read to its configured value, overrides and fallback. See which scripts read it on the client or server. |
| [OneSync entity inspector](docs/entity-inspector.md) | Compare a vehicle or ped on the server and up to two clients using a captured snapshot. |
| [Resource test runner](docs/resource-tests.md) | Run Lua tests with player, export and native fixtures in the Testing panel and open a failing assertion. |
| Resource API changes | Compare saved exports and events with Git HEAD and open the Lua calls affected by a change. |
| Placement capture | Record a heading or polygon in game, preview the coordinates and insert them into Lua. |
| State Bag Explorer | Find which scripts read, write or handle a state key and inspect its replication settings. |
| Pull request asset checks | Annotate new Enhanced and Legacy asset warnings in GitHub Actions. |
| NUI preview | Preview a local built UI, send JSON messages, mock callback responses and open Lua handlers. |
| Resource control | Restart the resource of the file you are editing with one shortcut; start, stop, ensure and refresh from menus. |
| Runtime log viewer | Follow a server log with errors and warnings coloured, filter recent output and open Lua stack traces in the editor, also from the terminal. |
| FiveM profiler | Open a saved client or server profile, inspect the scopes in a slow frame and compare resource time across two captures. |
| Workspace health | Check language-server availability, duplicate resource names and unresolved indexed dependencies. |
| Resource data checks | Find vehicle and weapon metadata that does not match what a resource streams, data files clients never receive, assets two resources stream under one name or that are too large, and mod kit or siren IDs in conflict. |
| Locale matrix | See which translations each language of a resource is missing. |
| server.cfg support | Complete commands, variables and resource names, and check what a server starts against the resources beside it. |
| Lua utilities | Calculate joaat hashes, pick RGB/hex colors, and convert JSON into an editable Lua table. |
| Resource assets | Browse files, preview supported media and GTA textures, and inspect asset references and manifest issues. |
| Audio editor | Search a GTA audio dictionary and author DAT54 sound sets, event mappings and wave references. Copy Lua for the event you created. |
| Game asset definitions | Press F12 on a literal particle effect, sound event or text label in a supported Lua native call to open its binary definition. |
| Binary asset diffs | Compare a saved game asset with Git HEAD to review changes to streams, records, translations, paths and metadata. |
| AWC wave banks | Preview a sound effect, add or replace a stream from a WAV, and select a bank stream from DAT54. |
| Particle dictionaries | Inspect YPT effects, emitters and texture references. Copy Lua for the selected effect. |
| Navigation and road paths | Inspect YNV polygons and YND nodes, follow links and overlay nearby path files on a YMAP. |
| GXT2 text dictionaries | Search and edit labels, add entries, and compare two language files by hash. |
| Map viewer | Click a `.ymap` or `.ytyp` to read entities, interiors, rooms and car generators, pick points on a top-down map and copy coordinates as Lua. |
| Map manifest viewer | Inspect the dependencies and other entries in `_manifest.ymf` or a `.ymf.xml` export. |
| Model viewer | Open a `.ydr`, `.ydd` or `.yft` in 3D, inspect embedded textures and export them as PNG. Open a `.ybn` to see the collision mesh. |
| Animation dictionaries | Click a `.ycd` to play its clips on a skeleton and copy the Lua that plays one. |
| YMT metadata | Open a `.ymt` to inspect its XML and save an XML copy of supported binary metadata. |
| Texture viewer and editor | Click a `.ytd` or `.dds` to preview every texture and copy names. Replace, add or delete textures of a `.ytd` from PNG files; mip levels and compression are done for you. |
| FiveM sidebar | Find the resources of your workspace and every tool behind one Activity Bar icon. |
| Coding assistant tools | Query resource information, diagnostics, symbol references and FiveM documentation through VS Code or MCP. |

This editor is part of **Qbox Lua (`qbx-lua`)**. Its language server,
[qbx-lua-ls](https://github.com/Qbox-project/qbx-lua/tree/main/crates/qbx_lua_ls), and the
`qbx-lint` command-line linter live in the [qbx-lua tooling workspace](https://github.com/Qbox-project/qbx-lua).
The editor and command-line linter share rule configuration, so your local feedback and CI checks can agree.

## Get started

1. Install **Qbox Lua - CfxLua & FiveM** from the
   [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Qbox.qbx-lua).
2. Open a resource folder containing `fxmanifest.lua`, or your server's `resources` folder.
3. Open a Lua file. Disable other Lua language-server extensions for that workspace
   if they produce duplicate diagnostics or completions.

Resources referenced by the manifest and located beside the open resource are
found automatically. If a dependency lives elsewhere, add its folder to
`qbxLua.library` in VS Code settings:

```json
{
  "qbxLua.library": [
    "/path/to/server/resources/[ox]/ox_lib",
    "/path/to/server/resources/[qbx]/qbx_core"
  ]
}
```

This extension runs in your editor. It does not need to be added to `server.cfg`
or started as a FiveM resource.

## Framework callback navigation

QB-Core's `Functions.CreateCallback` / `Functions.TriggerCallback` and ESX's
`RegisterServerCallback` / `TriggerServerCallback` use locally indexed server
registrations for callback-name completion and **Go to Definition**. Signature
help and parameter hints show the payload after the handler's `source` and `cb`
parameters. LuaCATS annotations on local handler functions supply their types.

Use the normal framework export initialization, including local aliases:

```lua
local Core = exports['qb-core']:GetCoreObject()
Core.Functions.TriggerCallback('garage:lookup', function(result)
    -- Use the response here.
end, 'central')
```

The adapters recognize framework imports and exports rather than relying on a
variable's name. ESX's `@es_extended/imports.lua` is supported too. Client/server
manifest entries and `IsDuplicityVersion()` guards establish the call's side.
Callback names must be literal strings, and the server handler must be available
in the indexed workspace or library. Conflicting handler payloads are omitted
from hints; definitions can still show all matching registrations.

This uses local code without fetching framework documentation. Async response
types, custom wrappers and client-callback/Await variants are outside these
adapters. Existing ox_lib callbacks remain supported.

## SQL highlighting

Queries are colored with VS Code's built-in SQL grammar. The first argument of
oxmysql calls such as `MySQL.query.await(...)`, `MySQL.insert(...)` and
`exports.oxmysql:execute(...)` is highlighted without annotations, as are the
queries of mysql-async and ghmattimysql calls and the query strings a
transaction is given. The query may follow on the next line, or be written as
`([[...]]):format(...)`.

Give your own query functions an `sql` first parameter, and their calls are
highlighted the same way:

```lua
---@param query sql
---@param params? table
function DB.fetch(query, params)
    return MySQL.query.await(query, params)
end

DB.fetch('SELECT * FROM players WHERE citizenid = ?', { citizenid })
```

`sql` is a `string` to the type checks. VS Code reads grammars when a window
starts, so after a new query function appears, a notification offers to reload
the window. Every window shares the grammar, so a function found in one
workspace is highlighted in the others too, until the extension updates. An
extension run from source keeps its checked-in grammars. Calls are matched by the name they are written with: `DB.fetch`,
`DB:query` for a function defined with `:`, or `exports.mydb:scalar` for an
export.

Any other string is highlighted when `---@language sql` is on the line above:

```lua
---@language sql
local query = [[
    SELECT id, plate FROM player_vehicles WHERE citizenid = ?
]]
```

Set `qbxLua.sqlHighlighting.enable` to `false` to read all of these as plain
strings; the change takes effect after the window reloads.

## Control resources from Explorer

While you edit any file of a resource, **Ctrl+Alt+R** (**Ctrl+Cmd+R** on macOS)
restarts that resource. The same action is **FiveM: Restart Resource** in the
Command Palette, the **FiveM** submenu of the editor and its tab, a button in
the editor title bar once a connection is configured, and the first entry of the
tool list behind the **Qbox Lua** status bar item. Without a file of a resource
in focus, the commands ask which resource you mean and list the one used last
first. **Ensure Resource** starts a resource or restarts a running one.

Right-click a resource folder in VS Code's normal Explorer and choose **FiveM →
Start Resource**, **Stop Resource**, **Restart Resource**, or **Open Manifest**.
Your existing folder hierarchy stays in place, including groups such as `[qbx]`
and `[ox]`. Actions appear on folders containing `fxmanifest.lua` or the legacy
`__resource.lua`, and target only that resource. Group folders and nested script
folders are not action targets.

Before the first server action, enter the server's hostname/IP, UDP port and
RCON password. You can also run **FiveM: Configure Resource Connection** from the
Command Palette. The address is saved for the current workspace; the password is
kept in VS Code's secret storage, outside project settings and source files.
**FiveM: Test Resource Connection** verifies a response using an echo command.
**FiveM: Forget Resource Connection** removes the saved address and password.

The server must have `rcon_password` configured and its RCON UDP port reachable
from the extension host. Use the game server's UDP port (usually `30120`), not
txAdmin's web port. FiveM RCON transmits the password without encryption; use it
over localhost or a trusted network/tunnel. Passwords containing whitespace or
control characters cannot be used by this client. See the
[Cfx server commands reference](https://docs.fivem.net/docs/server-manual/server-commands/#rcon_password-password).

Commands and server replies appear in **Output → Qbox Lua Resources**. A saved
connection is not a claim that the server is online. An action returns as soon
as the server has answered and gone quiet, usually well within a second. If no
reply arrives within ten seconds, the command may already have run; it is never
retried automatically. Cancelling only stops waiting for the response. RCON output is command response text, not a live
server log stream or a resource-state monitor.

Resource names must match the connected server. Duplicate names in the workspace
are rejected because RCON identifies resources by name, not by local path. Names
containing spaces or console syntax are also rejected. `start` starts a stopped
resource; `restart` restarts an already running one; `ensure` does whichever
applies. A resource added while the server runs is unknown to it until a
`refresh`: when the server answers that it cannot find the resource, the
extension offers **Refresh and Retry**, and **FiveM: Refresh Server Resource
List** sends `refresh` on its own. The extension does not upload files, start
FXServer itself, or automatically restart on save.

Discovery follows manifest and folder creation, renaming and deletion, supports
multiple workspace roots, and excludes `node_modules`, `.git`, `vendor` and
`.vscode-test`. When a resource folder appears, is renamed or is removed, the
language index is refreshed as well, so a downloaded resource or a `git checkout`
needs no manual reindex. Folders without Lua files, such as the build output of
an interface, do not cause one. Runtime actions require a trusted workspace. In Remote SSH/WSL,
the connection originates from the remote extension host; virtual filesystem
workspaces are not supported for resource controls.

## Follow runtime logs

Run **FiveM: Open Runtime Log** from the Command Palette and select an FXServer or
txAdmin UTF-8 log file accessible to the VS Code extension host. The tab follows
new output, including file rotation and truncation, and follows the same file
again the next time you open it; **Choose log file…** switches to another.
Script errors are shown in the error colour and warnings in the warning colour,
and **Errors and warnings only** hides everything else. Filter by text or
resource name, pause/resume, toggle autoscroll, or clear the displayed history.

Recognized Lua traces such as `@my_resource/server/main.lua:42` link to files inside
discovered workspace resources. Duplicate resource names prompt for a folder;
unavailable files are reported when opened. Runtime-internal paths and resources
outside workspace discovery remain plain text. The same traces are links in the
integrated terminal, so a server started there needs no log file to jump to code.

The viewer retains at most 1,000 lines and 512 KiB of text, with 8,192 characters
per line, and displays the latest 300 matching lines. Initial reads and large
catch-ups use a bounded recent suffix and report skipped output. **Clear view**
does not modify the log file. Closing the tab stops following the file and drops
its history. Only the path of the followed file is remembered, for the
workspace; log contents are never stored.
This feature reads a selected file and does not connect to txAdmin or stream RCON.

## Inspect a FiveM profiler capture

Record a workload in the FiveM client or FXServer console with `profiler record 500`.
When recording finishes, export it with `profiler saveJSON baseline.json`. Open the
file with **FiveM: Open Profiler Capture** and select a frame to inspect the timed
scopes. Where FiveM recorded a Lua function location, select it to open the
corresponding workspace file and line.

Use **Compare capture** to load a recording of the same workload after a change.
The comparison shows the change in milliseconds per complete frame for each
resource, so captures can have different lengths. [FiveM profiler guide](https://docs.fivem.net/docs/scripting-manual/debugging/using-profiler/)

## Check workspace health

Run **FiveM: Workspace Health** to check the language-server connection and its
current indexed resources. The tab reports duplicate resource names, missing
dependency/import targets and ambiguous names, with manifest links and searchable
issue lists. Separate paths identify resources sharing a name.

Choose **Refresh** to request a new snapshot. Save manifest changes first; normal
file watches or **Qbox Lua: Reindex Workspace** update index membership. A missing
indexed dependency can be outside configured folders or excluded from analysis.
The report does not verify a running server, individual imported files, computed
dependency names, runtime constraints, or replacement aliases from `provide`.
If the language server is unavailable, the tab shows that failure and offers its
output channel instead of claiming the workspace passed its checks.

Both runtime tools load on demand, reuse local files or the existing index, and
require no additional service or package dependency.

## Check resource data

Run **FiveM: Check Resource Data** for a report on what a server refuses to load
quietly. From a resource's **FiveM** menu it checks that resource; from the
Command Palette it checks every resource of the workspace and compares them:

- **Vehicles:** models in `vehicles.meta` that the resource does not stream,
  handling names no `handling.meta` defines, models without a `carvariations.meta`
  entry, and mod kits `carcols.meta` does not define.
- **Across resources:** mod kit and siren IDs used twice, vehicle models defined
  twice, and files that two resources stream under the same name.
- **Weapons:** archetype and weapon models that are neither streamed nor declared.
- **Data files:** `data_file` entries that match no file, that no `files` entry
  sends to clients, or whose type is misspelled; metadata that is not well-formed XML.
- **Streaming memory:** the largest streamed assets with the physical memory the
  game reserves for each, marking those at or above the 16 MiB at which the game
  starts warning.
- **Asset Escrow:** `escrow_ignore` patterns that match nothing, a missing
  `lua54 'yes'`, and which resources are escrowed. Those also show a lock in the
  FiveM sidebar.

Findings about text files are listed in the Problems panel too. See the
[resource checks guide](docs/resource-checks.md) for what each check can and cannot know.

**FiveM: Show Locale Matrix** compares the `.json` and `.lua` files in a
resource's `locales` folder: per language how many keys are missing, every
missing key with the base text, and translations whose `%s` or `%{name}`
placeholders differ from the base language.

## Edit server.cfg

`server.cfg`, and other `.cfg` files that hold server commands, get their own
language: highlighting, completion of commands, common variables and their
values, the resources and categories for `ensure`, and the files for `exec`.
Hovers explain commands and variables, and `exec` targets are links.

When the file has a `resources` folder beside it, what it starts is checked
against those resources: names and categories that do not exist, a resource
started twice, a dependency that is missing, and a resource listed before a
dependency it needs. See the [server.cfg guide](docs/server-cfg.md).

## Inspect resource relationships

Right-click a resource folder and choose **FiveM → Resource Details**, or run
**FiveM: Resource Details** from the Command Palette and choose a resource.
The tab shows indexed Lua file counts by client/server/shared/module context,
registered events and callbacks, exports, dependencies and dependents.
Search the event/export list and open a declaration at its source line.

The small diagram reads **dependents → selected resource → dependencies**.
Resource links switch the same tab to the linked resource. Missing and ambiguous
dependencies are labeled; duplicate names retain separate folder paths so you can
choose the intended resource. These relationships come from manifest dependencies
and script imports, not a live running-server state.

Choose **Refresh** to reload the current index snapshot. Unsaved Lua edits are
included; save manifest changes before refreshing their file counts or dependencies.
Counts cover indexed files and declarations, with notes for incomplete data and
display limits. Dynamic registrations and encrypted content may be unavailable.

The tab loads on demand, reuses the existing index and Explorer discovery, and
keeps your folder hierarchy intact. It requires no additional dependency or service.

## Check consumers of a changed resource API

Save your changes, then run **FiveM: Check Resource API Changes** in a trusted Git workspace. Choose the resource that provides the export or event. The report compares its saved manifest and Lua definitions with Git HEAD, then checks calls in the resources open in your workspace.

Open **Affected calls** to jump to a call the change breaks, such as a consumer still using a removed export. **Calls to review** includes changes such as a reordered parameter when the argument types alone cannot establish what the caller intended. **Definition changes** shows the old and new signatures. **Inspection notes** identifies gaps such as dynamic names or files outside the scan limits.

## Capture placements in game

Run **FiveM: Install Placement Companion** and select the resources folder of your development server. Grant the developers who will capture placements the `command.qbx_capture` ACE and start the companion. For a server using the admin group, the configuration is:

```cfg
add_ace group.admin command.qbx_capture allow
ensure qbx_editor_capture
```

In game, use `/qbx_capture point` at the desired position and heading. For a polygon, use `/qbx_capture start`, walk to each corner and use `/qbx_capture add`. After recording at least three corners, use `/qbx_capture finish`. Use `undo` to remove the last corner or `cancel` to discard the polygon in progress.

Place the cursor in a Lua file and run **FiveM: Open Placement Capture**. If the companion is outside the workspace, choose its locally accessible or mapped `qbx_editor_capture/captures.json`. Select the capture by player, session and time, review the heading or polygon preview, then insert the `vec4` or ordered table of `vec3` corners at the remembered selection.

## Explore state bags

Run **FiveM: Open State Bag Explorer** from the Command Palette, or right-click a state key in Lua to open it directly. Search a key such as `isLoggedIn` to find reads, writes and change handlers across saved resource scripts. Each reference shows its resource, client or server context, bag scope and replication setting when applicable. Select a reference to open the corresponding source.

The explorer also lists dynamic keys and wildcard handlers. These let you inspect a computed key or a handler registered for every key without attributing it to a particular literal.

## Check assets in pull requests

In a trusted workspace run **FiveM: Set Up Pull Request Asset Checks** and select your Git repository. Commit the generated `.github/actions/fivem-assets/` directory and `.github/workflows/fivem-assets.yml`. On each pull request, the workflow compares the proposed merge with the base commit and reports new actionable warnings for Enhanced and Legacy separately. A finding links to its asset or manifest declaration when a line is available.

Use the installed checker locally to compare two commits, or omit `--head` to check your saved working tree:

```sh
node .github/actions/fivem-assets/assetCi.cjs --root . --base origin/main --head HEAD
```

Both revisions must be available locally. Use `--format json` for machine-readable results. Exit code 0 means no new warnings, 1 means new actionable warnings, and 2 means the comparison could not be completed.

## Preview a NUI interface

In a trusted workspace, right-click a resource folder and choose **FiveM → Open
NUI Preview**, or run **FiveM: Open NUI Preview** from the Command Palette. The
resource needs a literal, local HTML `ui_page`, such as `web/dist/index.html`.
Build the frontend first, using a relative asset base such as `./`, then use
**Reload preview** after subsequent builds. **Choose resource…** switches resources
in the same tab.

Enter the payload your UI expects under **Message**, then choose **Send message**.
Under **Mock responses**, enter a JSON object whose keys are callback names and
whose values are their responses, then choose **Apply mocks**. **Callback activity**
shows recent requests and responses; **Open Lua handler** and the searchable
**Lua callbacks** list open matching indexed handlers.

Use a **Preset name** and **Save** to keep both JSON fields for that resource in
the current workspace. Loading a preset fills the fields without sending or
applying them; **Delete** explicitly removes it. Presets are extension workspace
state, not project files.

To share a sequence, use **Record** in the preview, exercise the UI, stop the
recording, and choose **Save as…**. Commit the `*.nui-scenario.json` file inside
the resource. A teammate can right-click it and choose **FiveM: Replay NUI
Scenario**. Replay starts in a fresh preview and identifies the failing step
when an expected callback times out or returns different JSON.

The preview runs browser UI scripts without a game runtime or Lua execution.
Assets must be in the local UI directory; external/CDN URLs, game assets and
other resources' assets are unsupported. A page's existing Content Security
Policy can also prevent it from loading or starting the preview bridge. See the
[NUI preview guide](docs/nui-preview.md) for examples and troubleshooting.

## Use Lua utilities

Run **Qbox Lua: Open Lua Utilities** to calculate joaat hashes in hexadecimal,
signed or unsigned form, convert RGB/hex colors, or turn JSON into a Lua table.
Each utility has explicit copy and insertion actions. The tab shows the Lua file
that will receive inserted text; focus another Lua editor to change it.

JSON conversion preserves integer text, quotes Lua keys safely and uses
`json.null` for null values by default. Review or edit the output before inserting
it. All calculations run locally. See the [Lua utilities guide](docs/lua-utilities.md)
for supported inputs and conversion choices.

## Browse resource assets

Right-click a resource folder and choose **FiveM → Browse Resource Assets**, or
run **FiveM: Browse Resource Assets** from the Command Palette. Search its asset
inventory, select a file for format information and supported previews, and open
the Lua or manifest locations that refer to it. Refresh after changing files.

Choose **Enhanced** or **Legacy** to see which streamed files that edition loads.
Enhanced selects the entire `stream_enhanced` directory when it exists and falls
back to `stream` when it is absent. Legacy selects `stream`. Under **Health checks**,
look for vehicle models whose declared texture dictionary is available only in the
other edition.

Supported previews include common browser media, DDS textures and supported
Legacy/Gen9 RSC7 YTD texture dictionaries. Texture and mip choices decode only the
selected image. Other GTA containers show available metadata; unsupported or
encrypted formats are identified explicitly. The browser also checks literal
manifest declarations and explains incomplete scan coverage. See the
[asset guide](docs/assets.md) for format support, limits and health checks.

## Inspect YMT metadata

Click a `.ymt` file or choose **FiveM: Open YMT Viewer** from the Command Palette
or the FiveM sidebar. The viewer identifies the format and shows an XML preview.
For binary metadata, choose **Open as XML** to search the complete document in
VS Code. Use **Save As** to export it, for example as `ped.ymt.xml`. For a
`.ymt` containing XML text, **Edit XML source** opens the original file.
Files ending in `.ymt.xml` open directly in the XML editor.

The viewer reads text XML, RSC7 META, RBF0 and PSO files with embedded schemas.
PSO fields the reader cannot interpret are marked in the inspection XML. Input
is limited to 64 MiB, with a 32 MiB input limit for text XML and PSO.

## Read maps and grab interior coordinates

Click a `.ymap` or `.ytyp` file, or run **FiveM: Open Map Viewer**. Binary and XML
files are both read. The viewer lists every entity with its world position and
heading, draws a top-down map you can pan, zoom and pick points on, and exports
binary files as CodeWalker-compatible XML.

For an interior (MLO), the viewer combines the archetype file with the map that
places it, so rooms, portals, doors and props appear at their world positions.
Picked points and room floors take their height from the interior's collision
file when the resource has one. Copy a position as `vec3` or `vec4`, a door as a
Lua table, a room as an `ox_lib` box zone, or the `GetInteriorAtCoords` lookup. Model names are recovered from the
resource's asset files and from name lists you add with **FiveM: Add Asset Name
List**. See the [map viewer guide](docs/map-viewer.md).

## Inspect a map manifest

Open a binary PSO `.ymf` such as `stream/_manifest.ymf` to inspect map and
archetype dependencies, HD texture bindings and interior bounds. Choose a group
to inspect its entries and use **Next** for longer tables. Names absent from
the binary's string tables appear as hashes. The viewer is read-only and
refreshes when the file changes on disk. A `.ymf.xml` export opens as text.
Use **FiveM: Open Map Manifest Viewer** in the Command Palette or Explorer to
inspect it as a table. Both formats have a 32 MiB input limit.

## Preview models and collision in 3D

Click a `.ydr`, `.ydd`, `.yft` or `.ybn` file, or run **FiveM: Open Model
Viewer**. Switch camera angles, detail levels and shading, overlay a wireframe,
grid or bounding box, and copy the model's size. Choose **Textures** to browse
embedded images, check the alpha channel or export a full-size PNG. The 3D view
also looks for diffuse textures in the resource's texture dictionaries. Collision
files are coloured by surface type. Legacy and Gen9 (GTA V Enhanced) model layouts
are both supported. See the [model viewer guide](docs/model-viewer.md).

## Edit audio dictionaries

Click a compiled audio dictionary such as `example_sounds.dat54.rel` or
`example_game.dat151.rel`. For a binary audio dictionary named simply `.dat`,
right-click it and choose **FiveM: Open Audio Editor**.

Search by name, hash or record type. Select a record and choose **Add from
selection** to copy its fields and references under a new name or hexadecimal
hash. In DAT54, **Add simple sound** creates a record for a stream in an existing
wave container. Enter the container path, stream name or hash, and wave slot.
The audio samples live in the AWC wave pack.

To play a wave by name from Lua, select a Simple Sound in a DAT54 dictionary
and choose **Create Playable Sound**. You can also start the command from the
Command Palette and choose a stream from a saved AWC. Enter the sound-set name
and event name. The editor adds the mapping to the set and creates the required
records in one undoable edit. Review the resource's mount declarations, save the
dictionary, and copy the generated `PlaySoundFromEntity` example.

To diagnose a silent event, put the cursor inside its literal name in Lua and
run **FiveM: Trace Sound**, or select the sound-set event in the Audio Editor
and choose **Trace Sound**. The report follows the event to its child record,
AWC bank and stream, and checks the resource's audio mounts. Select **Audition
wave** for a supported stream or **Open stream in wave bank** to inspect it.
Starting from the Audio Editor includes its unsaved dictionary edits.

Use the usual Save, Save As, Undo and Redo commands. The binary index stores
hashes. Configured asset name lists can supply display names after reopening.
DAT4 speech and configuration dictionaries open read-only.

## Work with wave banks

Open an `.awc` and select a stream to preview a mono PCM or ADPCM sound effect.
Use **Add WAV…** or **Replace with WAV…** to import a mono 16-bit PCM WAV into a
supported little-endian SFX bank. Save the bank before referring to a new
stream from another file. Interleaved banks expose their channel metadata.

In a DAT54 dictionary, choose **Add from wave bank…** to select a bank mounted
by the resource's `AUDIO_WAVEPACK` declaration, then pick its stream. AWC stores
only the low 29 bits of the stream hash. When the full identity is unknown,
enter the stream name or the full eight-digit REL hash. For an existing Simple
Sound, select the entry to preview the wave or jump to its bank.

## Inspect particles and paths

Open a `.ypt`, choose an effect and inspect its emitters and textures. **Copy
CfxLua snippet** uses the dictionary and effect names for the selected playback
mode.

Open a `.ynv` to pick a pedestrian polygon and follow its neighbors, or a
`.ynd` to pick a road node and inspect its links and lane counts. In a map or
path viewer, use **Add overlay** to load another file from the resource. Loading
adjacent tiles makes their cross-tile links navigable.

## Edit text dictionaries

Open a `.gxt2` and search its text or hexadecimal label hashes. Edit a
translation or choose **Add entry** to enter a label or hash and its text.
**Compare language…** opens a second dictionary alongside the current entries
and counts missing, extra and changed translations. Save edits with **Ctrl+S**.

## Follow an asset name from Lua

Put the cursor inside a literal effect name in `StartParticleFxLoopedAtCoord`,
an event name in `PlaySoundFromEntity`, or a label in `GetLabelText` and press
**F12**. Qbox Lua opens the matching particle effect, sound-set event or text
entry. If several resource files define it, choose by resource name and path.
For ordinary Lua symbols, F12 uses VS Code's regular Go to Definition.

## Review a binary asset change

In a trusted Git workspace, right-click the asset in Explorer or Source Control
and choose **FiveM: Compare Asset with Git HEAD**. The report compares the last
commit with the saved working file. For example, it can identify a replaced AWC
stream, show the old and new GXT2 text, or list the changed lane counts for a
YND node. Save pending edits before opening or refreshing the report.

## Find animation names

Click a `.ycd` file, or run **FiveM: Open Animation Dictionary**. The viewer lists
the clips and plays the selected one on a ped skeleton, including clips that
combine multiple animations. Scrub, step by frame or change speed. Copy the
dictionary name, the clip name, the current phase, an `ox_lib` `lib.playAnim`
call or a native snippet. See the [animation dictionary guide](docs/animation-viewer.md).

Texture files open the same way: click a `.ytd` or `.dds` for its textures, mip
levels and channels. A `.ytd` can be edited there: replace a texture with a PNG
file, add PNG files as new textures, rename or delete textures, and export them
as PNG. Sizes are rounded to powers of two, mip levels are generated and the
image is compressed for you; nothing is written until you save, and undo works.
**FiveM: New Texture Dictionary from Images** makes a `.ytd` from PNG files. See
the [texture viewer and editor guide](docs/texture-viewer.md).

## Connect coding assistants

Seven read-only tools expose resource discovery/details, workspace health, Lua
diagnostics, symbol references and bundled FiveM reference search/details.
VS Code versions with the Language Model Tool API can use them from the agent
tool picker. Other clients can launch the bundled MCP stdio server with Node and
explicit workspace folders; extensions can use the versioned public API.

**FiveM: Copy MCP Configuration** copies a ready configuration for Claude Code,
Cursor, VS Code or any `mcpServers` client, for the folders that are open. It
points at a launcher that keeps working when the extension updates; no file of
any assistant is changed. Run **FiveM: Show Coding Assistant Setup** for the
[setup guide](docs/assistant-tools.md).
The tools include partial-result notes and an explicit index refresh option after
saved-file changes. VS Code tools use current editor buffers; portable MCP reads
saved files. Tool results describe local static analysis and reference data.

## Create a resource

Run **FiveM: Create Resource** from the Command Palette, or right-click the
destination parent folder in Explorer and choose **FiveM: Create Resource**.
Choose a resource name and a **Plain Lua**, **Lua + ox_lib**, or **Qbox** starter.
The wizard opens a read-only editor preview of the destination and all four files:

```text
my_resource/
    fxmanifest.lua
    shared/config.lua
    client/main.lua
    server/main.lua
```

You can read and scroll the preview while the final picker stays open. Choose
**Create resource** when ready, change the name/starter/folder, or cancel. The
manifest opens after creation. Names can contain 1–64 ASCII letters, numbers,
underscores or hyphens; Windows device names are rejected.

The destination must be an existing folder on the extension host filesystem.
Groups such as `[local]` work, and the folder picker supports multiple workspace
roots. In Remote SSH/WSL, creation happens on the remote extension host. Choose
a parent outside any existing resource; the wizard rejects nested resources and
any existing destination, including an empty folder. If a write fails, cleanup
removes only unchanged files created by that attempt and preserves other content.

The ox_lib and Qbox starters declare their imports and dependencies. Those
dependencies must already be installed on your server. Generated entry files are
empty except for guidance comments, and shared configuration starts with an
empty `Config` table. See the [template maintenance notes](docs/resource-templates.md)
for the exact imports and source references. Creating a resource does not change
`server.cfg` or start it on a server.

Templates are bundled and work offline. The wizard is loaded from a separate
small JavaScript bundle when invoked; it adds no startup scan or watcher.

## Look up control and ped flag IDs

Hover `38` in `IsControlJustPressed(0, 38)` to see `INPUT_PICKUP`, its default
QWERTY binding **E** and Xbox binding **LB**, with a link to the Cfx reference.
Bindings are defaults; player remapping can change them.

Numeric flag arguments in `SetPedConfigFlag` and `GetPedConfigFlag` show their
documented flag names. Where the source only names a flag, the hover says that its
behavior is not documented. The references are bundled and work offline; opening
a source link requires a connection.

These hovers recognize the native and argument position. Variables, calculated
expressions, unknown IDs and functions that shadow a native do not receive an
ID reference tooltip.

## Browse the FiveM reference

Run **Qbox Lua: Open FiveM Reference** from the Command Palette to open a reference
tab beside your code. Search native names or hashes, control names or IDs, default
bindings, and ped configuration flag names or IDs. Native results can be filtered
by namespace and availability on the client, server or both.

The **Catalog** filter also offers blip sprites and colours, marker types, and the
names of vehicle, ped and weapon models. Blips, colours and markers insert their
ID; a model or weapon inserts its name as a CfxLua hash literal such as
`` `adder` ``, and its page shows the hash. These catalogs are generated from the
[FiveM game references](https://docs.fivem.net/docs/game-references/) and need no
language server.

Select a result to read its signature, parameters, return values and documentation,
or the control/flag reference. Copy its name, hash or ID, open its source, or insert
a Lua call with parameter placeholders or an ID into the Lua editor identified in
the tab. Open or focus a Lua file to choose an insertion target.

The tab loads on demand, pages results, and reuses the bundled data used by hovers.
Searching and reading work offline. Source links open in your browser. If the
language server is unavailable, restart it and retry from the tab.

## Browse and save Lua snippets

Run **Qbox Lua: Open Snippet Browser** (or **Show Snippets**) to open **FiveM
Snippets** beside your code. Search the existing Lua recipes, manifest templates
and your saved snippets by name, prefix, description or code. Filter by source,
preview the body, then insert it into the Lua editor named in the tab. **Copy
snippet** copies the exact snippet syntax, including placeholders.

Choose **New snippet** to add an editable starter, or **Duplicate** to customize
an existing recipe. Select Lua code and right-click **Qbox Lua: Save Selection as
Snippet** to save it literally, including dollar signs and backslashes. Each
action lets you choose a personal library or a workspace folder. Personal
snippets live in the extension's user storage and are available across projects
on that extension host. Workspace snippets live in
`.vscode/qbx-lua-snippets.json` at the chosen root, so you can commit and share them.

Use **Manage JSON** in the tab, **Edit Personal Snippets**, or **Edit Workspace
Snippets** to edit names, descriptions, search prefixes and code. Files accept
JSON comments and trailing commas. Entries use the familiar VS Code snippet
fields; `body` can be a string or an array of lines:

```json
{
  "My event handler": {
    "prefix": "my-event",
    "description": "Handle a resource event",
    "body": [
      "AddEventHandler('${1:resource}:${2:event}', function()",
      "\t$0",
      "end)"
    ]
  }
}
```

Insertion supports [VS Code's snippet placeholders and variables](https://code.visualstudio.com/docs/editing/userdefinedsnippets#_snippet-syntax).
Custom snippets are available through this browser; their prefixes are search
terms here and do not add completion suggestions. JSON edits refresh
the library. If one file has errors, the tab reports them while keeping other
libraries available. Adding a snippet preserves comments and refuses duplicate
names or unsaved JSON edits. The browser loads on demand; custom and manifest
snippets remain available when the language server is stopped.
Each library is limited to 1 MiB and 1,000 snippets; each snippet body can use up
to 128 KiB.

## Supported environments

- VS Code 1.85 or newer on **Windows x64/ARM64**, **Linux x64/ARM64**, **Alpine Linux x64/ARM64**
  and **macOS x64/ARM64**. The test suite runs on 1.85 and on the current release.
- Restricted Mode: Lua language features, the reference and the viewers work in a
  workspace you have not trusted. Resource control, the NUI preview, the assistant
  tools and a custom `qbxLua.server.path` or `qbxLua.library` wait for trust.
- FiveM / GTA V resources using CfxLua, including client, server and shared scripts.
- Qbox-specific checks are included; the Lua and FiveM tooling also works with resources
  that do not use Qbox.

**RedM:** the manifest completion includes `rdr3`, but the bundled native database
targets FiveM and currently excludes RedM-specific natives. Full RedM language
support is not advertised. Dynamic code, encrypted scripts and dependencies outside
the indexed workspace can also limit analysis.

## Project configuration

Add `qbxlint.toml` to your workspace to share lint and formatting preferences with
the [qbx-lint CLI and GitHub Action](https://github.com/Qbox-project/qbx-lua).
For example:

```toml
exclude = ["web/**", "**/vendor/**"]
ignore_diagnostics = ['\[standalone\]/']

[rules]
"unused-argument" = "off"

[format]
indent_width = 4
use_tabs = false
line_width = 120
quote_style = "preserve"
```

`exclude` removes files from analysis entirely. `ignore_diagnostics` takes gitignore-style
patterns for code you don't maintain: those files stay indexed for definitions and completion,
but their problems are hidden.

The extension registers itself as the default Lua formatter. Without a `qbxlint.toml`, the
formatter wraps lines longer than 120 columns; projects that keep long lines should raise
`line_width` before enabling format on save, or the first save reflows every long statement.

`quote_style` also sets the quotes that built-in snippets, completions and new resource manifests
write. With `preserve`, snippets follow the quote most strings of the file already use, and new
resource manifests use single quotes.

See the [configuration reference](https://github.com/Qbox-project/qbx-lua/blob/main/docs/reference.md)
and [rule list](https://github.com/Qbox-project/qbx-lua/blob/main/docs/rules.md).

## Editor settings

Search for `qbxLua` in VS Code Settings. One language server serves the whole
window. In a multi-root workspace, set `library`, `workspace.ignoreDir`, `diagnostics`,
`inlayHints` and `semanticTokens` in the workspace file.

To leave development resources and generated files out of Lua indexing and diagnostics,
add this to your user or workspace settings.

```json
{
  "qbxLua.workspace.ignoreDir": ["[dev]", "*.generated.lua", "resources/**/scratch"]
}
```

Bare names match at any depth. Square brackets are literal, so `[dev]` matches the
FiveM category folder. Paths with `/` start at each workspace root. Use `*` within a
path segment and `**` across folders. Changes rebuild the index automatically and
apply alongside `qbxlint.toml` exclusions. The setting affects the language server
and leaves the command-line linter unchanged.

| Setting | Default | Description |
| --- | --- | --- |
| `qbxLua.library` | `[]` | Extra dependency folders to index. |
| `qbxLua.workspace.ignoreDir` | `[]` | File and folder patterns to skip during Lua indexing and diagnostics. |
| `qbxLua.diagnostics.enable` | `true` | Show diagnostics. |
| `qbxLua.diagnostics.workspace` | `true` | Include files that are not open. |
| `qbxLua.diagnostics.rules` | `{}` | Rule levels: `off`, `hint`, `info`, `warning` or `error`. The levels a `qbxlint.toml` sets take precedence. |
| `qbxLua.diagnostics.strict` | `false` | Also report what TypeScript's strict mode does beyond lua-language-server, such as `n + 1` for a `number?`. A `strict` that a `qbxlint.toml` sets takes precedence. |
| `qbxLua.inlayHints.enable` | `true` | Show parameter names beside literal arguments. |
| `qbxLua.semanticTokens.enable` | `true` | Enable semantic highlighting. |
| `qbxLua.sqlHighlighting.enable` | `true` | Highlight SQL in database calls, calls of `sql` query functions and strings below `---@language sql`. Takes effect after the window reloads, for every window. |
| `qbxLua.hover.verbosity` | `1` | How much a hover shows when it opens, from `0` (the type alone) to `5`. A hover's `+` and `-` buttons show more or less of it. |
| `qbxLua.hover.rememberVerbosity` | `false` | Open hovers at the level last chosen with the `+` and `-` buttons, also after a restart. |
| `qbxLua.mapViewer.xmlFiles` | `"text"` | Open XML `.ymap` and `.ytyp` files as `text` or in the map `viewer`. Binary map files always open in the viewer. |
| `qbxLua.assets.nameLists` | `[]` | Name lists the asset viewers use to turn hashes back into names. Stored per machine. |
| `qbxLua.warnAboutOtherLuaExtensions` | `true` | Warn about other active Lua language servers. |
| `qbxLua.server.path` | `""` | Advanced: use a custom language-server binary. |
| `qbxLua.trace.server` | `"off"` | Advanced: trace language-server communication with `messages` or `verbose`. |

## Commands and troubleshooting

The **FiveM** icon in the Activity Bar lists your resources and every tool, and
clicking **Qbox Lua** in the status bar lists the same tools with the actions
for the resource you are editing first. The commands are also in the Command
Palette: search for **Qbox Lua** for the language tools below and for **FiveM**
for everything about resources and game files.

- **Open Snippet Browser** opens the recipe and custom snippet tab.
- **Save Selection as Snippet** saves selected Lua code to a personal or workspace library.
- **Edit Personal Snippets** and **Edit Workspace Snippets** open the editable JSON libraries.
- **Open FiveM Reference** opens the searchable native, control and ped flag reference.
- **Open Lua Utilities** opens hashes, colors and JSON-to-Lua conversion.
- **Show Tools and Status** and **Show Output** help diagnose server startup and indexing.
- **Reset SQL Highlighting Functions** drops the query functions that other workspaces added to SQL highlighting.
- **Reindex Workspace** refreshes indexed files and manifests.
- **Restart Language Server** also reloads library and workspace configuration.

Search for **FiveM: Create Resource** to open the resource creation wizard.
**FiveM: Browse Resource Assets** opens asset previews and checks;
**FiveM: Open Map Viewer**, **FiveM: Open Map Manifest Viewer**, **FiveM: Open Model Viewer** and **FiveM: Open Animation Dictionary** open a game file you pick;
**FiveM: Check Resource Data** and **FiveM: Show Locale Matrix** open the check reports;
**FiveM: Show Coding Assistant Setup** opens the VS Code/API/MCP guide and
**FiveM: Copy MCP Configuration** copies the configuration for an assistant.

Tool tabs come back after a window reload, each with the resource it showed.

If a resource dependency is missing from completion or navigation, check that it
is available beside the workspace or included in `qbxLua.library`. When reporting
an issue, include the extension version, operating system and a small reproduction.

## Other editors

The bundled server, `qbx-lua-ls`, is also available as a standalone executable.
The [editor setup guide](https://github.com/Qbox-project/qbx-editor/blob/main/docs/editors.md)
covers the Zed extension in `integrations/zed` and includes Neovim 0.11+ and Helix
configuration examples. None of these has been integration-tested in its editor;
VS Code has an automated integration suite.

Other LSP clients need their own configuration or adapter. The VS Code commands,
status bar and syntax grammars are part of this extension. A JetBrains integration
is not included.

## Manual installation

Marketplace installation selects the matching platform package and supports normal
extension updates. For an offline or manual installation, download your platform's
`.vsix` from [GitHub Releases](https://github.com/Qbox-project/qbx-editor/releases)
and run **Extensions: Install from VSIX** in VS Code.

You can also install from the Marketplace through the terminal:

```sh
code --install-extension qbox.qbx-lua
```

## Development

To build the extension, run its tests or use the Extension Development Host, see
[CONTRIBUTING.md](https://github.com/Qbox-project/qbx-editor/blob/main/CONTRIBUTING.md).

## License

[GPL-3.0-or-later](https://github.com/Qbox-project/qbx-editor/blob/main/LICENSE).
