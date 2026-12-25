local function display(value)
    if type(value) == "string" then return string.format("%q", value) end
    if type(value) == "table" or type(value) == "function" or type(value) == "thread" then
        return "<" .. type(value) .. ">"
    end
    return tostring(value)
end

return function(root, resourceName, loadScript, joaat)
    local players, registeredExports, environments = {}, {}, {}
    local fixture, globals = {}, {}

    -- Test and resource chunks share FiveM fixtures. Each resource has its own _G.
    for _, name in ipairs({
        "_VERSION", "assert", "error", "getmetatable", "ipairs", "next", "pairs", "pcall",
        "rawequal", "rawget", "rawlen", "rawset", "select", "setmetatable", "tonumber",
        "tostring", "type", "xpcall", "coroutine", "math", "string", "table", "utf8",
    }) do
        globals[name] = _G[name]
    end
    globals.print = function(...)
        local parts = {}
        for i = 1, select("#", ...) do parts[i] = tostring(select(i, ...)) end
        io.stderr:write(table.concat(parts, "\t"), "\n")
    end
    globals.joaat, globals.GetHashKey = joaat, joaat
    globals.IsDuplicityVersion = function() return true end

    function fixture.player(id, values)
        id = math.tointeger(id)
        assert(id and id >= 0, "Expected a non-negative integer player ID")
        values = values or {}
        players[id] = {
            name = values.name or ("Player " .. id),
            identifiers = { table.unpack(values.identifiers or {}) },
            ped = values.ped or 0,
            bucket = values.bucket or 0,
        }
    end

    local function player(id)
        return players[tonumber(id)]
    end
    function globals.GetPlayers()
        local ids = {}
        for id in pairs(players) do ids[#ids + 1] = id end
        table.sort(ids)
        for i, id in ipairs(ids) do ids[i] = tostring(id) end
        return ids
    end
    function globals.GetPlayerName(id)
        local p = player(id)
        return p and p.name
    end
    function globals.GetPlayerIdentifiers(id)
        local p = player(id)
        return p and { table.unpack(p.identifiers) } or {}
    end
    function globals.GetNumPlayerIdentifiers(id)
        local p = player(id)
        return p and #p.identifiers or 0
    end
    function globals.GetPlayerIdentifier(id, index)
        local p = player(id)
        return p and p.identifiers[index + 1]
    end
    function globals.GetPlayerIdentifierByType(id, kind)
        for _, identifier in ipairs(globals.GetPlayerIdentifiers(id)) do
            if identifier:match("^([^:]+):") == kind then return identifier end
        end
    end
    function globals.GetPlayerPed(id)
        local p = player(id)
        return p and p.ped or 0
    end
    function globals.GetPlayerRoutingBucket(id)
        local p = player(id)
        return p and p.bucket or 0
    end
    function globals.SetPlayerRoutingBucket(id, bucket)
        local p = assert(player(id), "Unknown fixture player " .. tostring(id))
        p.bucket = bucket
    end

    function fixture.native(name, callback)
        assert(type(name) == "string" and type(callback) == "function", "Expected a native name and function")
        globals[name] = callback
    end

    function fixture.export(resource, name, callback)
        assert(type(resource) == "string" and type(name) == "string" and type(callback) == "function",
            "Expected a resource, export name and function")
        registeredExports[resource] = registeredExports[resource] or {}
        registeredExports[resource][name] = callback
    end

    local function exportProxy(resource)
        return setmetatable({}, {
            __index = function(proxy, name)
                return function(...)
                    local registry = registeredExports[resource]
                    local callback = registry and registry[name]
                    if not callback then error("No such export " .. name .. " in resource " .. resource, 2) end
                    if rawequal(select(1, ...), proxy) then return callback(select(2, ...)) end
                    return callback(...)
                end
            end,
        })
    end

    local function environment(resource)
        if not environments[resource] then
            local env = setmetatable({}, { __index = globals })
            env._G = env
            env.GetCurrentResourceName = function() return resource end
            env.exports = setmetatable({}, {
                __call = function(_, name, callback) fixture.export(resource, name, callback) end,
                __index = function(proxies, target)
                    local proxy = exportProxy(target)
                    rawset(proxies, target, proxy)
                    return proxy
                end,
            })
            environments[resource] = env
        end
        return environments[resource]
    end

    function fixture.load(relativePath, resource)
        assert(type(relativePath) == "string", "Expected a relative Lua script path")
        relativePath = relativePath:gsub("\\", "/")
        assert(relativePath:match("%.lua$") and not relativePath:match("^/")
            and not relativePath:match("^%a:") and not ("/" .. relativePath .. "/"):find("/../", 1, true),
            "Expected a .lua path relative to the resource root")
        return loadScript(root .. "/" .. relativePath, environment(resource or resourceName))
    end

    function fixture.equal(actual, expected, message)
        if actual ~= expected then
            local detail = "Expected " .. display(expected) .. ", got " .. display(actual)
            error(message and (message .. ": " .. detail) or detail, 2)
        end
    end

    return fixture, environment(resourceName)
end
