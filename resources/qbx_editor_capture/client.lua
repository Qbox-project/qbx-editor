RegisterNetEvent('qbx_editor_capture:sample', function(requestId)
    if source ~= 65535 then return end
    local ped = PlayerPedId()
    if ped == 0 or not DoesEntityExist(ped) then
        TriggerServerEvent('qbx_editor_capture:result', requestId)
        return
    end

    local position = GetEntityCoords(ped)
    local heading = GetEntityHeading(ped) % 360
    TriggerServerEvent('qbx_editor_capture:result', requestId, position.x, position.y, position.z, heading)
end)

RegisterNetEvent('qbx_editor_capture:message', function(message)
    if source ~= 65535 then return end
    print(('[Qbox capture] %s'):format(message))
    TriggerEvent('chat:addMessage', { args = { 'Qbox capture', message } })
end)
