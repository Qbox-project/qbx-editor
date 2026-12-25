local inspect = QbxInspect
local integer = inspect.integer
local resource, filename = GetCurrentResourceName(), 'snapshots.json'
local maxSnapshots, maxBytes = 32, 1024 * 1024
local journal

local function arrayOfSize(value, minimum, maximum)
    if type(value) ~= 'table' or #value < minimum or #value > maximum then return false end
    local meta = getmetatable(value)
    if type(meta) == 'table' and meta.__jsontype == 'object' then return false end
    local count = 0
    for key in pairs(value) do
        if not integer(key, 1, #value) then return false end
        count = count + 1
    end
    return count == #value
end

local function onlyFields(value, allowed)
    if type(value) ~= 'table' then return false end
    for key in pairs(value) do
        if not allowed[key] then return false end
    end
    return true
end

function inspect.literalKey(key)
    return type(key) == 'string' and #key <= 64 and key:match('^[A-Za-z0-9_:%.%-]+$')
end

local entryFields = { key = true, status = true, value = true }
local function validState(state, keys)
    if not arrayOfSize(state, #keys, #keys) then return false end
    for i, key in ipairs(keys) do
        local entry = state[i]
        if not onlyFields(entry, entryFields) or entry.key ~= key then return false end
        if entry.status == 'value' then
            if not inspect.scalar(entry.value) then return false end
        elseif entry.value ~= nil or (entry.status ~= 'missing' and entry.status ~= 'unsupported'
            and entry.status ~= 'unavailable') then return false end
    end
    return true
end

local rowFields = {
    status = true, sampledAt = true, networkId = true, entityType = true, model = true,
    owner = true, routingBucket = true, playerSource = true, playerRoutingBucket = true, state = true,
}

-- Wire observations contain only facts the responding client can observe. The server
-- attaches the source, timestamp and player bucket to the validated row.
function inspect.validRow(row, networkId, keys, origin)
    if not onlyFields(row, rowFields) then return false end
    if origin == 'wire' then
        if row.sampledAt ~= nil then return false end
    elseif not integer(row.sampledAt, 1, 9007199254740991) then return false end
    if origin == 'client' then
        if not integer(row.playerSource, 1, 0x7fffffff) then return false end
        if row.playerRoutingBucket ~= nil and not integer(row.playerRoutingBucket, 0, 0x7fffffff) then return false end
    elseif row.playerSource ~= nil or row.playerRoutingBucket ~= nil then return false end
    if row.status ~= 'visible' then
        if row.status ~= 'notVisible' and row.status ~= 'unavailable'
            and (origin ~= 'client' or (row.status ~= 'offline' and row.status ~= 'timeout')) then return false end
        return row.networkId == nil and row.entityType == nil and row.model == nil and row.state == nil
            and row.owner == nil and row.routingBucket == nil
    end
    return row.networkId == networkId and (row.entityType == 'vehicle' or row.entityType == 'ped')
        and integer(row.model, 0, 0xffffffff) and (row.owner == nil or integer(row.owner, 1, 0x7fffffff))
        and (row.routingBucket == nil or (origin == 'server' and integer(row.routingBucket, 0, 0x7fffffff)))
        and validState(row.state, keys)
end

local snapshotFields = {
    id = true, requestedAt = true, completedAt = true, playerSource = true, networkId = true,
    selection = true, keys = true, server = true, clients = true,
}
local function validSnapshot(snapshot)
    if not onlyFields(snapshot, snapshotFields) or type(snapshot.id) ~= 'string'
        or #snapshot.id > 96 or not snapshot.id:match('^[A-Za-z0-9%-]+$')
        or not integer(snapshot.requestedAt, 1, 9007199254740991)
        or not integer(snapshot.completedAt, snapshot.requestedAt, 9007199254740991)
        or not integer(snapshot.playerSource, 1, 0x7fffffff) or not integer(snapshot.networkId, 1, 65535)
        or (snapshot.selection ~= 'current' and snapshot.selection ~= 'aimed' and snapshot.selection ~= 'netId')
        or not arrayOfSize(snapshot.keys, 0, 8) or not arrayOfSize(snapshot.clients, 0, 2) then return false end
    local seen = {}
    for _, key in ipairs(snapshot.keys) do
        if not inspect.literalKey(key) or seen[key] then return false end
        seen[key] = true
    end
    local function validSample(row, origin)
        return inspect.validRow(row, snapshot.networkId, snapshot.keys, origin)
            and integer(row.sampledAt, snapshot.requestedAt, snapshot.completedAt)
    end
    if not validSample(snapshot.server, 'server') then return false end
    for _, row in ipairs(snapshot.clients) do
        if not validSample(row, 'client') or seen[row.playerSource] then return false end
        seen[row.playerSource] = true
    end
    return true
end

local function readJournal()
    local raw = LoadResourceFile(resource, filename)
    if raw == nil then return {} end
    if #raw > maxBytes then return end
    local ok, data, nextByte = pcall(json.decode, raw)
    if not ok or not onlyFields(data, {version = true, snapshots = true}) or data.version ~= 1
        or not arrayOfSize(data.snapshots, 0, maxSnapshots) then return end
    if type(nextByte) == 'number' and raw:sub(nextByte):find('%S') then return end
    local ids = {}
    for _, snapshot in ipairs(data.snapshots) do
        if not validSnapshot(snapshot) or ids[snapshot.id] then return end
        ids[snapshot.id] = true
    end
    return data.snapshots
end

function inspect.save(snapshot)
    if not journal then journal = readJournal() end
    if not journal then return 'Cannot read snapshots.json. Check the journal on the development server.' end
    local nextJournal = inspect.array()
    for i = math.max(1, #journal - maxSnapshots + 2), #journal do
        nextJournal[#nextJournal + 1] = journal[i]
    end
    nextJournal[#nextJournal + 1] = snapshot
    local ok, encoded
    repeat
        ok, encoded = pcall(json.encode, { version = 1, snapshots = nextJournal })
        if not ok or type(encoded) ~= 'string' then return 'Could not encode snapshots.json.' end
        if #encoded <= maxBytes then break end
        table.remove(nextJournal, 1)
    until #nextJournal == 0
    if #nextJournal > 0 then
        local wrote, success = pcall(SaveResourceFile, resource, filename, encoded, #encoded)
        if wrote and success then
            journal = nextJournal
            return ('Saved snapshot %s. Select this ID in Qbox Lua.'):format(snapshot.id)
        end
    end
    return 'Could not save snapshots.json. Check server write access and retry.'
end
