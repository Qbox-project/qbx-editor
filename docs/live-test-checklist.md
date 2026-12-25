# Live test checklist

Checks for the unreleased tools that need a running FiveM server. Run parts 1–3 on
Enhanced first, then on Legacy. Stop at the first failure in a part and note the
step, the server build, and the F8 and server console output.

| | Enhanced | Legacy |
|---|---|---|
| Server build | | |
| 1. Setup | | |
| 2. Placement capture | | |
| 3. OneSync inspector | | |
| 4. Other tools | | |

## 1. Setup

You need two connected clients, called A and B below. On Enhanced, one PC is
enough: set `sv_devMode true`, connect, press F8 and choose **Debug → Launch
Additional Client**. On Legacy, start a second client with `-cl2`.
([FiveM guide](https://docs.fivem.net/docs/client-manual/running-two-fivem-clients/))

- [ ] Install the VSIX you intend to release and open the server folder in VS Code.
- [ ] Run **FiveM: Install Placement Companion** and **FiveM: Install OneSync
      Inspector Companion**. Choose the server's `resources` folder for both.
- [ ] Create `resources/livetest` with the two files below.
- [ ] Add the lines below to `server.cfg` and restart the server. Skip the
      `add_ace` lines if your admin group already has `command allow`.
- [ ] All three resources start without errors in the server console.

```cfg
add_ace group.admin command.qbx_capture allow
add_ace group.admin command.qbx_inspect allow
ensure qbx_editor_capture
ensure qbx_editor_inspect
ensure livetest
```

```lua
-- resources/livetest/fxmanifest.lua
fx_version 'cerulean'
game 'gta5'
server_script 'server.lua'
```

```lua
-- resources/livetest/server.lua
RegisterCommand('livetest_where', function(source)
    local ped = GetPlayerPed(source)
    print(source, GetEntityCoords(ped), GetEntityHeading(ped))
end, true)

RegisterCommand('livetest_car', function(source)
    local ped = GetPlayerPed(source)
    local position = GetEntityCoords(ped)
    local car = CreateVehicleServerSetter(`sultan`, 'automobile', position.x + 3.0, position.y, position.z, GetEntityHeading(ped))
    local state = Entity(car).state
    state:set('garage:plate', 'DEV42', true)
    state:set('locked', false, true)
    state:set('livetest:server', 5, false)
    state:set('livetest:table', { 1 }, true)
    print('net ID', NetworkGetNetworkIdFromEntity(car))
end, true)

RegisterCommand('livetest_weapon', function(source)
    GiveWeaponToPed(GetPlayerPed(source), `weapon_pistol`, 50, false, true)
end, true)

RegisterCommand('livetest_bucket', function(_, args)
    SetPlayerRoutingBucket(args[1], tonumber(args[2]))
end, true)
```

## 2. Placement capture

- [ ] **Point.** Client A stands still and runs `/livetest_where`, then
      `/qbx_capture point`. Chat shows `Saved point <ID>`.
- [ ] **Insert.** Put the cursor in a Lua file and run **FiveM: Open Placement
      Capture**. Choose that ID and insert it. The `vec4` matches the position and
      heading in the server console, allowing for rounding.
- [ ] **Polygon.** Run `/qbx_capture start`, `add` at four corners, `undo`, `add`
      again, then `finish`. The preview has four corners in the order you walked.
- [ ] **Live update.** With the panel open, capture another point. It appears in
      the list without **Refresh**.
- [ ] **Two players.** A and B each capture a point. Each entry shows the right
      server player ID.
- [ ] **Restart.** Run `restart qbx_editor_capture` in the server console and
      capture a point. The earlier captures are still listed.
- [ ] **Permission.** Run `add_ace group.admin command.qbx_capture deny` in the
      server console. `/qbx_capture point` is refused and `captures.json` does not
      change. Undo it with `remove_ace group.admin command.qbx_capture deny`.

If a command is accepted but no `Saved` message follows, check the event guard
first: both companions ignore events unless `source` is `65535` on the client.
The offline tests assume that value.

## 3. OneSync inspector

Replace `A` and `B` with the clients' server player IDs. Start with both players
close together on foot.

- [ ] **Baseline.** A runs `/livetest_car`, gets in the driver's seat and runs
      `/qbx_inspect current clients=A,B keys=garage:plate,locked,livetest:server,livetest:table,livetest:none`.
      Chat shows `Saved snapshot <ID>`.
- [ ] **Compare.** Run **FiveM: Open OneSync Entity Inspector** and select it:

| Row | Server | Clients A and B |
|---|---|---|
| Entity presence | Present | Present |
| Network ID | same as the server console | same |
| Owner (server ID) | A | A |
| `garage:plate` | `"DEV42"` | `"DEV42"` |
| `locked` | `false` | `false` |
| `livetest:server` | `5` | Key absent, marked **Differs** |
| `livetest:table` | Unsupported value | Unsupported value |
| `livetest:none` | Key absent | Key absent |

- [ ] **Owner change.** A gets out and B drives the car a short distance. B runs
      `/qbx_inspect current clients=A,B`. The owner is now B in every column.
- [ ] **Routing bucket.** B gets out. Run `/livetest_bucket B 7`, wait a few
      seconds, then A gets in the car and inspects it again. B shows **Not visible**
      with player bucket `7`, and the entity bucket is still `0`. Reset it with
      `/livetest_bucket B 0`.
- [ ] **Distance.** Move B across the map. A inspects the car again. B shows
      **Not visible** with player bucket `0`.
- [ ] **Offline client.** Inspect with `clients=999`. The result is **Client
      offline** and arrives immediately.
- [ ] **Aimed.** Bring B back. A gets out, runs `/livetest_weapon`, aims at the empty
      car and runs `/qbx_inspect aimed`. The network ID is the car's. Repeat while
      aiming at B's ped. The entity type is `ped`.
- [ ] **By ID.** Run `/qbx_inspect <car's network ID>` from the other side of the
      map. The server column still shows **Present**.
- [ ] **Restart.** Run `restart qbx_editor_inspect` in the server console and
      inspect again. The earlier snapshots are still listed.

## 4. Other tools

- [ ] **Audio.** In a resource with a wave bank, add a WAV, run **FiveM: Create
      Playable Sound**, save, restart the resource and reconnect. The copied
      `PlaySoundFromEntity` call plays the sound. **Trace Sound** finds no problem.
- [ ] **Resource control.** Set `rcon_password`, then use **Restart Resource** on
      `livetest`. It restarts and VS Code shows the server's reply. Enhanced
      [changed what remote commands return](https://docs.fivem.net/docs/developers/legacy-vs-enhanced/),
      so check the reply as well as the restart.
- [ ] **Profiler.** Run `profiler record 500`, then
      `profiler saveJSON baseline.json` on the server, and again in a client. Both
      files open in **FiveM: Open Profiler Capture**, and a Lua scope links to its line.
- [ ] **Convars.** Pick a convar that `server.cfg` sets. The value in **FiveM: Open
      Convar Explorer** matches what the server console prints for its name.
- [ ] **Pull request checks.** In a test GitHub repository, commit the files from
      **FiveM: Set Up Pull Request Asset Checks**. A pull request that deletes a
      file named in `fxmanifest.lua` gets an annotation on that line. One that
      leaves assets alone passes.

## Clean up

Remove `qbx_editor_capture`, `qbx_editor_inspect` and `livetest` from `resources`
and `server.cfg`.
