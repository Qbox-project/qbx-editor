-- One invocation runs one explicitly selected declaration in a fresh Lua VM.
local function setupError(message)
    io.stderr:write(message, "\n")
    os.exit(2)
end

if _VERSION ~= "Lua 5.4" then setupError("Resource tests require Lua 5.4; found " .. _VERSION) end
if #arg ~= 3 or not arg[3]:match("^[1-9]%d*$") then
    setupError("Usage: lua -E runner.lua <absolute resource root> <absolute test file> <declaration line>")
end

local root = arg[1]:gsub("\\", "/"):gsub("/+$", "")
local testFile = arg[2]:gsub("\\", "/")
local selectedLine = tonumber(arg[3])
local directory = arg[0]:match("^(.*[/\\])") or "./"
local source = dofile(directory .. "source.lua")
local newFixtures = dofile(directory .. "fixtures.lua")
local loadedFiles, locationError = {}, {}

local function loadScript(path, environment)
    local file, openError = io.open(path, "rb")
    if not file then error(openError, 2) end
    local input, readError = file:read("*a")
    file:close()
    if not input then error(readError, 2) end

    local translated, line, message = source.translate(input)
    if not translated then error(setmetatable({ file = path, line = line, message = message }, locationError), 0) end
    local chunk, syntaxError = load(translated, "@" .. path, "t", environment)
    if not chunk then
        line, message = syntaxError:match("^.-:(%d+): (.*)$")
        error(setmetatable({ file = path, line = tonumber(line) or 1, message = message or syntaxError }, locationError), 0)
    end
    loadedFiles["@" .. path] = path
    return chunk()
end

local function captureFailure(err)
    if type(err) == "table" and getmetatable(err) == locationError then return err end
    local ok, message = pcall(tostring, err)
    if not ok then message = "Lua error with an unreadable message" end
    local level = 2
    while true do
        local info = debug.getinfo(level, "Sl")
        if not info then break end
        if loadedFiles[info.source] and info.currentline > 0 then
            local prefix = info.short_src .. ":" .. info.currentline .. ": "
            if message:sub(1, #prefix) == prefix then message = message:sub(#prefix + 1) end
            return { file = loadedFiles[info.source], line = info.currentline, message = message }
        end
        level = level + 1
    end
    return { file = testFile, line = selectedLine, message = message }
end

local function run()
    math.randomseed(0, 0)
    local fixture, environment = newFixtures(root, root:match("([^/]+)$"), loadScript, source.joaat)
    local selected
    environment.test = function(name, callback)
        assert(type(name) == "string" and type(callback) == "function", "Expected test(name, function(t) ... end)")
        local info = debug.getinfo(callback, "S")
        if info.source == "@" .. testFile and info.linedefined == selectedLine then
            assert(not selected, "Multiple tests declared on the selected line")
            selected = callback
        end
    end
    loadScript(testFile, environment)
    environment.test = nil
    if not selected then error("No test declared on the selected line. Refresh test discovery and try again.", 0) end
    selected(fixture)
end

local function jsonString(value)
    local escaped = value:gsub('[%z\1-\31"\\]', function(char)
        if char == '"' then return '\\"' end
        if char == '\\' then return '\\\\' end
        return string.format("\\u%04x", string.byte(char))
    end)
    return '"' .. escaped .. '"'
end

local passed, result = xpcall(run, captureFailure)
result = passed and { file = testFile, line = selectedLine, message = "" } or result
io.write("QBX_TEST_RESULT ", '{"status":', jsonString(passed and "passed" or "failed"),
    ',"file":', jsonString(result.file), ',"line":', result.line, ',"message":', jsonString(result.message), "}\n")
os.exit(passed and 0 or 1)
