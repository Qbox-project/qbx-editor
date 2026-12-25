QbxInspect = {}
local inspect = QbxInspect

local arrayMeta = { __jsontype = 'array' }
function inspect.array(values)
    return setmetatable(values or {}, arrayMeta)
end

function inspect.integer(value, minimum, maximum)
    return type(value) == 'number' and math.tointeger(value) ~= nil
        and value >= minimum and value <= maximum
end

function inspect.scalar(value)
    local kind = type(value)
    if kind == 'boolean' then return true end
    if kind == 'number' then
        -- The editor parses JSON numbers as doubles. Avoid silently rounding a Lua integer.
        return value > -math.huge and value < math.huge and value == value + 0.0
    end
    return kind == 'string' and #value <= 256 and utf8.len(value) ~= nil
end

local function readState(networkId, keys)
    local state = inspect.array()
    local bag = ('entity:%d'):format(networkId)
    for i, key in ipairs(keys) do
        local ok, value = pcall(GetStateBagValue, bag, key)
        local entry = { key = key }
        if not ok then
            entry.status = 'unavailable'
        elseif value == nil then
            entry.status = 'missing'
        elseif inspect.scalar(value) then
            entry.status, entry.value = 'value', value
        else
            entry.status = 'unsupported'
        end
        state[i] = entry
    end
    return state
end

local function observe(networkId, keys, server)
    if not server and not NetworkDoesEntityExistWithNetworkId(networkId) then
        return { status = 'notVisible' }
    end
    local entity = NetworkGetEntityFromNetworkId(networkId)
    if entity == 0 or not DoesEntityExist(entity) then return { status = 'notVisible' } end
    if NetworkGetNetworkIdFromEntity(entity) ~= networkId then return { status = 'unavailable' } end
    local kind = GetEntityType(entity)
    if kind ~= 1 and kind ~= 2 then return { status = 'unavailable' }, entity, 'unsupportedType' end
    local row = {
        status = 'visible', networkId = networkId, entityType = kind == 1 and 'ped' or 'vehicle',
        model = GetEntityModel(entity) & 0xffffffff, state = readState(networkId, keys),
    }
    local ok, owner = pcall(NetworkGetEntityOwner, entity)
    if ok and inspect.integer(owner, 0, 0x7fffffff) then
        if not server then ok, owner = pcall(GetPlayerServerId, owner) end
        if ok and inspect.integer(owner, 1, 0x7fffffff) then row.owner = owner end
    end
    if server then
        local available, bucket = pcall(GetEntityRoutingBucket, entity)
        if available and inspect.integer(bucket, 0, 0x7fffffff) then row.routingBucket = bucket end
    end
    return row, entity
end

function inspect.sample(networkId, keys, server)
    -- An entity can despawn between any two native calls.
    local ok, row, entity, reason = pcall(observe, networkId, keys, server)
    if not ok then return { status = 'unavailable' } end
    return row, entity, reason
end
