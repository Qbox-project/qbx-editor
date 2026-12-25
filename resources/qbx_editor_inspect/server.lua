local inspect = QbxInspect
local prefix, command = 'qbx_editor_inspect:', 'qbx_inspect'
local ace = 'command.' .. command
local usage = 'Use /qbx_inspect <current|aimed|netId> [clients=12,23] [keys=garage:plate,locked].'
local timeoutMs = 10000
local runId = ('%x-%x-%x'):format(os.time(), math.random(0, 0x7fffffff), math.random(0, 0x7fffffff))
local serial = 0
local byId, byPlayer = {}, {}

local function message(player, text)
    TriggerClientEvent(prefix .. 'message', player, text)
end

local function authorized(player)
    return inspect.integer(player, 1, 0x7fffffff) and GetPlayerName(player)
        and IsPlayerAceAllowed(tostring(player), ace)
end

local function parseNumber(text, limit)
    if not text:match('^%d+$') then return end
    local value = tonumber(text)
    if inspect.integer(value, 1, limit) then return value end
end

local function options(args)
    if #args < 1 or #args > 3 then return end
    local target = args[1]
    local networkId = parseNumber(target, 65535)
    if not networkId and target ~= 'current' and target ~= 'aimed' then return end
    local lists = {}
    for i = 2, #args do
        local name, csv = args[i]:match('^(%a+)=(.+)$')
        if (name ~= 'clients' and name ~= 'keys') or lists[name] or #csv > 519 then return end
        local list, seen = inspect.array(), {}
        for token in (csv .. ','):gmatch('([^,]*),') do
            local value
            if name == 'clients' then
                value = parseNumber(token, 0x7fffffff)
                if #list == 2 or not value then return end
            else
                value = token
                if #list == 8 or not inspect.literalKey(value) then return end
            end
            if seen[value] then return end
            seen[value] = true
            list[#list + 1] = value
        end
        lists[name] = list
    end
    return networkId and 'netId' or target, networkId, lists.clients or {}, lists.keys or inspect.array()
end

local function remove(request)
    local snapshot = request.snapshot
    byId[snapshot.id], byPlayer[snapshot.playerSource] = nil, nil
end

local function stampClient(request, index, row)
    local player = request.snapshot.clients[index].playerSource
    row.playerSource = player
    row.sampledAt = math.max(request.snapshot.requestedAt, os.time())
    if row.status ~= 'offline' and GetPlayerName(player) then
        local ok, bucket = pcall(GetPlayerRoutingBucket, tostring(player))
        if ok and inspect.integer(bucket, 0, 0x7fffffff) then row.playerRoutingBucket = bucket end
    end
    request.snapshot.clients[index] = row
end

local function finishIfReady(request)
    local snapshot = request.snapshot
    if not snapshot.server then return end
    local latest = snapshot.server.sampledAt
    for _, row in ipairs(snapshot.clients) do
        if not row.status then return end
        latest = math.max(latest, row.sampledAt)
    end
    remove(request)
    if authorized(snapshot.playerSource) then
        snapshot.completedAt = math.max(latest, os.time())
        message(snapshot.playerSource, inspect.save(snapshot))
    end
end

local function expire(request)
    local snapshot = request.snapshot
    if not snapshot.server then
        remove(request)
        if authorized(snapshot.playerSource) then message(snapshot.playerSource, 'Entity selection timed out.') end
        return
    end
    for i, row in ipairs(snapshot.clients) do
        if not row.status then
            stampClient(request, i, { status = GetPlayerName(row.playerSource) and 'timeout' or 'offline' })
        end
    end
    finishIfReady(request)
end

local function startTimer(request)
    request.started = GetGameTimer()
    local phase = request.snapshot.server ~= nil
    SetTimeout(timeoutMs, function()
        if byId[request.snapshot.id] == request and (request.snapshot.server ~= nil) == phase then
            expire(request)
        end
    end)
end

local function current(request)
    if not request then return false end
    if not authorized(request.snapshot.playerSource) then remove(request) return false end
    if ((GetGameTimer() - request.started) & 0xffffffff) >= timeoutMs then expire(request) return false end
    return true
end

local function startSamples(request, networkId)
    local snapshot = request.snapshot
    snapshot.networkId = networkId
    local server, entity, reason = inspect.sample(networkId, snapshot.keys, true)
    if reason == 'unsupportedType' then
        remove(request)
        return message(snapshot.playerSource, 'Select a networked vehicle or ped.')
    end
    request.entity = entity
    snapshot.server = server
    server.sampledAt = math.max(snapshot.requestedAt, os.time())
    local waiting = false
    for i, row in ipairs(snapshot.clients) do
        if not row.status then
            if GetPlayerName(row.playerSource) then
                waiting = true
                TriggerClientEvent(prefix .. 'sample', row.playerSource, snapshot.id, networkId, snapshot.keys)
            else
                stampClient(request, i, { status = 'offline' })
            end
        end
    end
    if waiting then startTimer(request) else finishIfReady(request) end
end

RegisterCommand(command, function(sender, args)
    local player = tonumber(sender)
    if not authorized(player) then return end
    local mode, networkId, clients, keys = options(args)
    if not mode then return message(player, usage) end
    if current(byPlayer[player]) then return message(player, 'Waiting for your current inspection.') end
    serial = serial + 1
    local snapshot = {
        id = ('%s-%x'):format(runId, serial), playerSource = player, requestedAt = os.time(),
        selection = mode, keys = keys, clients = inspect.array(),
    }
    local request = { snapshot = snapshot }
    byId[snapshot.id], byPlayer[player] = request, request
    for i, target in ipairs(clients) do
        snapshot.clients[i] = { playerSource = target }
        if not GetPlayerName(target) then stampClient(request, i, { status = 'offline' }) end
    end
    if networkId then return startSamples(request, networkId) end
    startTimer(request)
    TriggerClientEvent(prefix .. 'select', player, snapshot.id, mode)
end, true)

RegisterNetEvent(prefix .. 'selected', function(id, networkId)
    local request = byId[id]
    if not request or request.snapshot.playerSource ~= tonumber(source) or request.snapshot.server
        or not current(request) then return end
    if not inspect.integer(networkId, 1, 65535) then
        remove(request)
        return message(request.snapshot.playerSource, 'No networked vehicle or ped selected.')
    end
    startSamples(request, networkId)
end)

RegisterNetEvent(prefix .. 'result', function(id, networkId, row)
    local request = byId[id]
    if not request or not request.snapshot.server or request.snapshot.networkId ~= networkId then return end
    local snapshot, player = request.snapshot, tonumber(source)
    for i, pending in ipairs(snapshot.clients) do
        if pending.playerSource == player and not pending.status then
            if not current(request) or not GetPlayerName(player)
                or not inspect.validRow(row, networkId, snapshot.keys, 'wire') then return end
            -- Net IDs can be reused. Discard a sample if the server handle observed
            -- at dispatch no longer resolves to the same entity.
            if request.entity then
                local ok, entity = pcall(NetworkGetEntityFromNetworkId, networkId)
                if not ok or entity ~= request.entity then row = { status = 'unavailable' } end
            end
            if row.state then row.state = inspect.array(row.state) end
            stampClient(request, i, row)
            return finishIfReady(request)
        end
    end
end)

AddEventHandler('playerDropped', function()
    local player = tonumber(source)
    if byPlayer[player] then remove(byPlayer[player]) end
    for _, request in pairs(byId) do
        for i, pending in ipairs(request.snapshot.clients) do
            if pending.playerSource == player and not pending.status then
                stampClient(request, i, { status = 'offline' })
                finishIfReady(request)
                break
            end
        end
    end
end)
