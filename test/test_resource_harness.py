"""Run with python -m unittest discover -s test -p test_resource_harness.py.

Set LUA54 to the interpreter path if Lua 5.4 is outside PATH.
"""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from textwrap import dedent


RUNNER = Path(__file__).resolve().parents[1] / "runtime" / "resource-tests" / "runner.lua"
PREFIX = "QBX_TEST_RESULT "


class ResourceHarnessTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        configured = os.environ.get("LUA54")
        for candidate in ([configured] if configured else ["lua5.4", "lua54", "lua"]):
            executable = shutil.which(candidate)
            if executable:
                probe = subprocess.run([executable, "-E", "-v"], capture_output=True, timeout=5)
                if b"Lua 5.4." in probe.stdout + probe.stderr:
                    cls.lua = executable
                    return
        if configured:
            raise RuntimeError(f"LUA54 does not point to a Lua 5.4 interpreter: {configured}")
        raise unittest.SkipTest("Set LUA54 or install Lua 5.4 to run resource harness tests")

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "sample resource"
        self.root.mkdir()
        self.test_file = self.root / "sample_test.lua"

    def script(self, path, source):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(dedent(source).lstrip("\n"), encoding="utf-8")
        return file

    def run_case(self, line, expected="passed"):
        process = subprocess.run(
            [self.lua, "-E", str(RUNNER), str(self.root), str(self.test_file), str(line)],
            cwd=self.root, capture_output=True, encoding="utf-8", timeout=5,
        )
        self.assertEqual(process.returncode, 0 if expected == "passed" else 1, process.stderr + process.stdout)
        self.assertTrue(process.stdout.startswith(PREFIX), process.stdout)
        result = json.loads(process.stdout[len(PREFIX):])
        self.assertEqual(result["status"], expected)
        return result, process.stderr

    def test_explicit_scripts_players_exports_and_natives(self):
        self.script("fxmanifest.lua", "error('manifest must never run')")
        self.script("other.lua", "error('unrequested script must never run')")
        self.script("provider/init.lua", """
            counter = 0
            exports('lookup', function(id, middle, suffix)
                assert(middle == nil and suffix == '!')
                counter = counter + 1
                return GetPlayerName(id) .. suffix, counter, GetCurrentResourceName()
            end)
        """)
        self.script("server.lua", """
            counter = 100
            exports('query', function(id)
                local name, count, owner = exports['provider']:lookup(id, nil, '!')
                return name, count, owner, CustomNative(id), counter
            end)
        """)
        self.script(self.test_file, """
            test('uses resource fixtures', function(t)
                t.player(12)
                t.player('3', { name = 'Pat', identifiers = {'license:abc', 'steam:xyz'}, ped = 400, bucket = 2 })
                t.native('CustomNative', function(id) return GetPlayerPed(id) end)
                t.export('inventory', 'get', function(id) return id, 'apple' end)
                t.load('provider/init.lua', 'provider')
                t.load('server.lua')
                local name, count, owner, value, counter = exports[GetCurrentResourceName()]:query(3)
                t.equal(name, 'Pat!')
                t.equal(owner, 'provider')
                t.equal(count, 1)
                t.equal(value, 400)
                t.equal(counter, 100)
                local id, item = exports.inventory:get('item ID')
                t.equal(id, 'item ID')
                t.equal(item, 'apple')
                t.equal(table.concat(GetPlayers(), ','), '3,12')
                t.equal(GetPlayerName(44), nil)
                t.equal(GetPlayerRoutingBucket('3'), 2)
                SetPlayerRoutingBucket(3, 10)
                t.equal(GetPlayerRoutingBucket(3), 10)
                t.equal(GetNumPlayerIdentifiers('3'), 2)
                t.equal(GetPlayerIdentifier(3, 0), 'license:abc')
                t.equal(GetPlayerIdentifierByType(3, 'steam'), 'steam:xyz')
                local identifiers = GetPlayerIdentifiers('3')
                identifiers[1] = 'changed'
                t.equal(GetPlayerIdentifier(3, 0), 'license:abc')
            end)
        """)
        self.run_case(1)

    def test_isolation_selection_and_deterministic_random(self):
        self.script(self.test_file, """
            test('seed', function(t)
                t.player(99)
                t.export('a', 'b', function() return true end)
                math.custom = true
            end)
            test('clean', function(t)
                t.equal(math.custom, nil)
                t.equal(#GetPlayers(), 0)
                t.equal(pcall(function() exports.a:b() end), false)
                print(math.random(1, 10000000))
            end)
            test('unselected', function() error('other case ran') end)
        """)
        self.run_case(1)
        first = self.run_case(6)
        self.run_case(1)
        self.assertEqual(self.run_case(6), first)
        result, _ = self.run_case(20, "failed")
        self.assertEqual(result["line"], 20)
        self.assertIn("No test declared", result["message"])

    def test_hash_translation_handles_lua_lexical_context(self):
        self.script(self.test_file, r"""
            test('backticks', function(t)
                -- `invalid hash comment
                --[==[ brackets ]] `another comment
                'string' ]==]
                local literal = [==[`adder` " ' ]=] -- `]==]
                t.equal(literal, "`adder` \" ' ]=] -- `")
                local quote = 'escaped \' `'
                t.equal(quote, "escaped ' `")
                t.equal(`ADDER`, -1216765807)
                t.equal(`a_m_y_skater_01`, -1044093321)
                t.equal(`adder`, GetHashKey('ADDER'))
            end)
        """)
        self.run_case(1)

    def test_assertions_map_to_original_test_and_loaded_resource(self):
        self.script(self.test_file, r"""
            test('assertion', function(t)
                local model = `adder`
                t.equal(model, 1, 'fixture "test"\nsecond line')
            end)
            test('resource error', function(t)
                t.load('server/vehicles.lua')
                exports[GetCurrentResourceName()]:vehicle()
            end)
        """)
        resource = self.script("server/vehicles.lua", """
            exports('vehicle', function()
                local model = `adder`
                assert(model == 1, 'wrong model')
            end)
        """)
        result, _ = self.run_case(1, "failed")
        self.assertEqual((Path(result["file"]), result["line"]), (self.test_file, 3))
        self.assertIn('fixture "test"\nsecond line', result["message"])
        result, _ = self.run_case(5, "failed")
        self.assertEqual((Path(result["file"]), result["line"], result["message"]), (resource, 3, "wrong model"))

    def test_load_compile_and_hash_errors_map_through_long_paths(self):
        relative = "src/" + "vehicles_" * 9 + ".lua"
        self.script(self.test_file, f"""
            test('compile', function(t)
                t.load('{relative}')
            end)
        """)
        script = self.script(relative, "local model = `adder`\nlocal broken + 1\n")
        result, _ = self.run_case(1, "failed")
        self.assertEqual((Path(result["file"]), result["line"]), (script, 2))
        script.write_bytes(b"-- ignored `\r\nlocal model = `broken\r\n")
        result, _ = self.run_case(1, "failed")
        self.assertEqual((Path(result["file"]), result["line"]), (script, 2))
        self.assertIn("backtick", result["message"])

    def test_load_rejects_parent_path_and_diagnoses_absent_script(self):
        self.script(self.test_file, """
            test('load', function(t)
                t.equal(pcall(t.load, '../other.lua'), false)
                t.load('absent.lua')
            end)
        """)
        result, _ = self.run_case(1, "failed")
        self.assertEqual((Path(result["file"]), result["line"]), (self.test_file, 3))
        self.assertIn("absent.lua", result["message"])


if __name__ == "__main__":
    unittest.main()
