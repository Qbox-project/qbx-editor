-- CfxLua uses the signed 32-bit Jenkins hash for backtick literals.
local function joaat(value)
    local hash = 0
    for i = 1, #value do
        local byte = value:byte(i)
        if byte >= 65 and byte <= 90 then byte = byte + 32 end
        if byte >= 128 then byte = byte - 256 end
        hash = (hash + byte) & 0xffffffff
        hash = (hash + (hash << 10)) & 0xffffffff
        hash = hash ~ (hash >> 6)
    end
    hash = (hash + (hash << 3)) & 0xffffffff
    hash = hash ~ (hash >> 11)
    hash = (hash + (hash << 15)) & 0xffffffff
    if hash >= 0x80000000 then return hash - 0x100000000 end
    return hash
end

local function afterLongBracket(source, start)
    local equals = source:match("^%[(=*)%[", start)
    if not equals then return nil end
    local _, finish = source:find("]" .. equals .. "]", start + #equals + 2, true)
    return (finish or #source) + 1
end

local function afterQuotedString(source, start, quote)
    local pos = start + 1
    while pos <= #source do
        local nextSpecial = source:find("[" .. quote .. "\\]", pos)
        if not nextSpecial then break end
        if source:sub(nextSpecial, nextSpecial) == quote then return nextSpecial + 1 end
        pos = nextSpecial + 2
    end
    return #source + 1
end

local function lineAt(source, position)
    local line, pos = 1, 1
    while true do
        local found = source:find("[\r\n]", pos)
        if not found or found >= position then return line end
        local pair = source:sub(found, found + 1)
        pos = found + ((pair == "\r\n" or pair == "\n\r") and 2 or 1)
        line = line + 1
    end
end

local function translate(source)
    source = source:gsub("^\239\187\191", "")
    if not source:find("`", 1, true) then return source end

    local parts, pos, unchangedStart = {}, 1, 1
    while true do
        pos = source:find("[`'\"%[%-]", pos)
        if not pos then break end
        local char = source:sub(pos, pos)
        if char == "'" or char == '"' then
            pos = afterQuotedString(source, pos, char)
        elseif source:sub(pos, pos + 1) == "--" then
            pos = afterLongBracket(source, pos + 2) or source:find("[\r\n]", pos) or (#source + 1)
        elseif char == "[" then
            pos = afterLongBracket(source, pos) or (pos + 1)
        elseif char == "`" then
            local finish = source:find("[`\\\r\n]", pos + 1)
            if not finish or source:sub(finish, finish) ~= "`" then
                return nil, lineAt(source, pos), "Expected an unescaped, single-line backtick hash literal"
            end
            parts[#parts + 1] = source:sub(unchangedStart, pos - 1)
            parts[#parts + 1] = "(" .. joaat(source:sub(pos + 1, finish - 1)) .. ")"
            pos = finish + 1
            unchangedStart = pos
        else
            pos = pos + 1
        end
    end
    parts[#parts + 1] = source:sub(unchangedStart)
    return table.concat(parts)
end

return { translate = translate, joaat = joaat }
