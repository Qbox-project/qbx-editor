local prefix = 'qbx_editor_inspect:'

local function selectEntity(mode)
    local entity
    if mode == 'aimed' then
        local aimed, target = GetEntityPlayerIsFreeAimingAt(PlayerId())
        if aimed then entity = target end
    elseif mode == 'current' then
        local ped = PlayerPedId()
        if ped == 0 or not DoesEntityExist(ped) then return end
        local vehicle = GetVehiclePedIsIn(ped, false)
        entity = vehicle ~= 0 and vehicle or ped
    end
    if not entity or entity == 0 or not DoesEntityExist(entity) then return end
    local kind = GetEntityType(entity)
    if (kind == 1 or kind == 2) and NetworkGetEntityIsNetworked(entity) then
        return NetworkGetNetworkIdFromEntity(entity)
    end
end

RegisterNetEvent(prefix .. 'select', function(id, mode)
    if source ~= 65535 then return end
    local ok, networkId = pcall(selectEntity, mode)
    TriggerServerEvent(prefix .. 'selected', id, ok and networkId or nil)
end)

RegisterNetEvent(prefix .. 'sample', function(id, networkId, keys)
    if source ~= 65535 then return end
    local row = QbxInspect.sample(networkId, keys, false)
    TriggerServerEvent(prefix .. 'result', id, networkId, row)
end)

RegisterNetEvent(prefix .. 'message', function(message)
    if source ~= 65535 then return end
    print(('[Qbox inspect] %s'):format(message))
    TriggerEvent('chat:addMessage', { args = { 'Qbox inspect', message } })
end)
