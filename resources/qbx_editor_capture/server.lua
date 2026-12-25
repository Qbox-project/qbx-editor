local resource = GetCurrentResourceName()
local filename = 'captures.json'
local maxCaptures, maxCorners, maxBytes = 32, 128, 1024 * 1024
local command = 'qbx_capture'
local ace = 'command.' .. command
local usage = 'Use /qbx_capture point, start, add, undo, finish, or cancel.'

local sessions = {}
local journal
local runId = ('%x-%x-%x'):format(os.time(), math.random(0, 0x7fffffff), math.random(0, 0x7fffffff))
local serial = 0

local function newId()
    serial = serial + 1
    return ('%s-%x'):format(runId, serial)
end

local function validId(value)
    return type(value) == 'string' and #value <= 96 and value:match('^[A-Za-z0-9%-]+$')
end

local function positiveInteger(value)
    return type(value) == 'number' and value > 0 and math.tointeger(value) ~= nil
end

local function coordinate(value)
    return type(value) == 'number' and value >= -100000 and value <= 100000
end

local function validHeading(value)
    return type(value) == 'number' and value >= 0 and value < 360
end

local function fieldCount(value)
    if type(value) ~= 'table' then return 0 end
    local count = 0
    for _ in pairs(value) do count = count + 1 end
    return count
end

local function validArray(value, minimum, maximum)
    if type(value) ~= 'table' then return false end
    local count = #value
    if count < minimum or count > maximum then return false end
    for key in pairs(value) do
        if not positiveInteger(key) or key > count then return false end
    end
    for i = 1, count do
        if value[i] == nil then return false end
    end
    return true
end

local function validPosition(value, withHeading)
    return fieldCount(value) == (withHeading and 4 or 3)
        and coordinate(value.x) and coordinate(value.y) and coordinate(value.z)
        and (not withHeading or validHeading(value.heading))
end

local function validCapture(capture)
    if fieldCount(capture) ~= 6 or not validId(capture.id) or not validId(capture.sessionId)
        or not positiveInteger(capture.playerSource) or not positiveInteger(capture.capturedAt) then
        return false
    end
    if capture.kind == 'point' then return validPosition(capture.point, true) end
    if capture.kind ~= 'polygon' or not validArray(capture.corners, 3, maxCorners) then return false end
    for _, corner in ipairs(capture.corners) do
        if not validPosition(corner, false) then return false end
    end
    return true
end

local function loadJournal()
    local raw = LoadResourceFile(resource, filename)
    if raw == nil then return {} end
    if #raw > maxBytes then return nil end
    local ok, data, nextByte = pcall(json.decode, raw)
    if not ok or fieldCount(data) ~= 2 or data.version ~= 1
        or not validArray(data.captures, 0, maxCaptures) then return nil end
    if type(nextByte) == 'number' and raw:sub(nextByte):find('%S') then return nil end
    local ids, owners = {}, {}
    for _, capture in ipairs(data.captures) do
        if not validCapture(capture) or ids[capture.id] then return nil end
        local owner = owners[capture.sessionId]
        if owner and owner ~= capture.playerSource then return nil end
        ids[capture.id] = true
        owners[capture.sessionId] = capture.playerSource
    end
    return data.captures
end

local function message(player, text)
    TriggerClientEvent('qbx_editor_capture:message', player, text)
end

local function save(player, session, capture)
    if not journal then journal = loadJournal() end
    if not journal then
        message(player, 'Cannot read captures.json. Check the journal on the development server.')
        return false
    end
    capture.id = newId()
    capture.sessionId = session.id
    capture.playerSource = player
    capture.capturedAt = os.time()

    -- Keep the previous journal and any active polygon intact until the synchronous write succeeds.
    local nextJournal = {}
    for i = math.max(1, #journal - maxCaptures + 2), #journal do
        nextJournal[#nextJournal + 1] = journal[i]
    end
    nextJournal[#nextJournal + 1] = capture
    local encoded = json.encode({ version = 1, captures = nextJournal })
    local ok, written = false, false
    if type(encoded) == 'string' and #encoded <= maxBytes then
        ok, written = pcall(SaveResourceFile, resource, filename, encoded, #encoded)
    end
    if not ok or not written then
        message(player, 'Could not save captures.json. Check server write access and retry.')
        return false
    end
    journal = nextJournal
    message(player, ('Saved %s %s. Select this ID in Qbox Lua.'):format(capture.kind, capture.id))
    return true
end

local function authorizedPlayer(sender)
    local player = tonumber(sender)
    if not positiveInteger(player) then return nil end
    if GetPlayerName(player) and IsPlayerAceAllowed(tostring(player), ace) then return player end
    sessions[player] = nil
end

local function requestSample(player, session, action)
    local pending = { id = newId(), action = action, expires = os.time() + 10 }
    session.pending = pending
    TriggerClientEvent('qbx_editor_capture:sample', player, pending.id)
end

RegisterCommand(command, function(sender, args)
    local player = authorizedPlayer(sender)
    if not player then return end
    if #args ~= 1 then return message(player, usage) end
    local action = args[1]
    local session = sessions[player]
    if not session then
        session = { id = newId() }
        sessions[player] = session
    end

    if action == 'cancel' then
        session.pending, session.corners = nil, nil
        return message(player, 'Capture canceled.')
    end
    if session.pending and os.time() < session.pending.expires then
        return message(player, 'Waiting for the current sample. Use cancel to discard it.')
    end
    session.pending = nil
    if action == 'point' then return requestSample(player, session, action) end
    if action == 'start' then
        if session.corners then return message(player, 'Finish or cancel the current polygon first.') end
        session.corners = {}
        return message(player, 'Polygon started. Use /qbx_capture add at each corner.')
    end
    if action ~= 'add' and action ~= 'undo' and action ~= 'finish' then return message(player, usage) end
    local corners = session.corners
    if not corners then return message(player, 'Start a polygon with /qbx_capture start.') end
    if action == 'add' then
        if #corners >= maxCorners then return message(player, 'A polygon can have up to 128 corners.') end
        return requestSample(player, session, action)
    end
    if action == 'undo' then
        if #corners == 0 then return message(player, 'The polygon has no corners to undo.') end
        table.remove(corners)
        return message(player, ('Removed last corner. %d remaining.'):format(#corners))
    end
    if #corners < 3 then return message(player, 'Add at least three corners before finishing.') end
    if save(player, session, { kind = 'polygon', corners = corners }) then session.corners = nil end
end, true)

RegisterNetEvent('qbx_editor_capture:result', function(requestId, x, y, z, heading, ...)
    local player = authorizedPlayer(source)
    local session = sessions[player]
    local pending = session and session.pending
    if not pending or pending.id ~= requestId then return end
    session.pending = nil
    if os.time() >= pending.expires then return message(player, 'Sample expired. Capture it again.') end
    if select('#', ...) ~= 0 or not coordinate(x) or not coordinate(y) or not coordinate(z)
        or not validHeading(heading) then
        return message(player, 'No valid player position was received. Capture it again.')
    end
    local position = { x = x, y = y, z = z }
    if pending.action == 'point' then
        position.heading = heading
        save(player, session, { kind = 'point', point = position })
    else
        local corners = session.corners
        corners[#corners + 1] = position
        message(player, ('Added corner %d.'):format(#corners))
    end
end)

AddEventHandler('playerDropped', function()
    sessions[tonumber(source)] = nil
end)
