# Run Lua resource tests

Use a standalone Lua 5.4 interpreter on your PATH, or set **Qbox Lua › Testing: Lua Path** (`qbxLua.testing.luaPath`) to its executable. Enable workspace trust to run tests. [Lua downloads](https://www.lua.org/ftp/)

Save a file ending in `_test.lua` inside a manifest resource. Start each test with a literal name and callback on the same line. Open **FiveM: Open Resource Tests** or the VS Code Testing view. Run a case, a file or a resource. Select a failure to open its source location.

For a garage that exports a storage operation, this is a complete example:

```lua
-- server/garage.lua
local stored = {}

exports('storeVehicle', function(plate)
    if stored[plate] then return false, 'already stored' end
    stored[plate] = true
    return true
end)
```

```lua
-- tests/garage_test.lua
test('rejects a vehicle stored twice', function(t)
    t.load('server/garage.lua')
    local garage = exports[GetCurrentResourceName()]
    t.equal(garage:storeVehicle('DEV42'), true)
    local ok, reason = garage:storeVehicle('DEV42')
    t.equal(ok, false)
    t.equal(reason, 'already stored')
end)
```

Each case runs in a fresh process. Use `t.player(12, { name = 'Pat', bucket = 2 })` for player fixtures, `t.export('inventory', 'count', fn)` for a dependency export, and `t.native('NativeName', fn)` for a native override. Load the scripts the test needs with `t.load(relativePath)`. Its optional second argument assigns the script to a simulated resource name while keeping paths relative to the test resource.

The harness includes player, identifier and routing-bucket helpers, simple backtick hashes and server-side exports. Tests using game entities, vectors, Citizen scheduling or other runtime facilities need explicit fixtures or a running FiveM server. Resource manifests identify test roots; the harness runs the scripts requested by the test.
