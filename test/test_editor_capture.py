"""Offline companion tests. Run with Python 3, lupa (Lua 5.4), Node 22.18+ and npm ci."""

import json
import subprocess
import unittest
from pathlib import Path

from lupa.lua54 import LuaRuntime, lua_type


RESOURCE = Path(__file__).resolve().parents[1] / "resources" / "qbx_editor_capture"
PREFIX = "qbx_editor_capture:"


def json_value(value):
    if lua_type(value) != "table":
        return value
    fields = dict(value.items())
    if fields and all(isinstance(key, int) for key in fields):
        return [json_value(fields[key]) for key in range(1, len(fields) + 1)]
    return {key: json_value(item) for key, item in fields.items()}


class CaptureTest(unittest.TestCase):
    def setUp(self):
        self.server = LuaRuntime()
        self.client = LuaRuntime()
        self.now = 1800000000
        self.file = None
        self.writable = True
        self.allowed = {1, 2}
        self.sent = []
        self.returned = []
        self.server_events = {}
        self.client_events = {}
        self.xyz = {"x": -10.125, "y": 2.5, "z": 4.25}
        env = self.server.globals()
        env.os.time = lambda: self.now
        env.GetCurrentResourceName = lambda: RESOURCE.name
        env.GetPlayerName = lambda player: str(player) if player in (1, 2, 3) else None
        env.IsPlayerAceAllowed = lambda player, ace: ace == "command.qbx_capture" and int(player) in self.allowed
        env.RegisterCommand = self.register_command
        env.RegisterNetEvent = self.server_events.__setitem__
        env.AddEventHandler = self.server_events.__setitem__
        env.TriggerClientEvent = lambda *args: self.sent.append(args)
        env.LoadResourceFile = self.read_file
        env.SaveResourceFile = self.save_file
        env.json = self.server.table(
            encode=lambda value: json.dumps(json_value(value), allow_nan=False),
            decode=lambda raw: self.server.table_from(json.loads(raw), recursive=True),
        )
        self.load_server()
        env = self.client.globals()
        env.RegisterNetEvent = self.client_events.__setitem__
        env.TriggerServerEvent = lambda *args: self.returned.append(args)
        env.PlayerPedId = lambda: 21
        env.DoesEntityExist = lambda entity: entity == 21
        env.GetEntityCoords = lambda ped: self.client.table_from(self.xyz)
        env.GetEntityHeading = lambda ped: 270.875
        self.client.execute((RESOURCE / "client.lua").read_text())

    def load_server(self):
        self.server.execute((RESOURCE / "server.lua").read_text())

    def read_file(self, resource, path):
        self.assertEqual((resource, path), (RESOURCE.name, "captures.json"))
        return self.file

    def save_file(self, resource, path, raw, size):
        self.assertEqual((resource, path), (RESOURCE.name, "captures.json"))
        self.assertEqual(size, len(raw.encode("utf-8")))
        if self.writable:
            self.file = raw
        return self.writable

    def register_command(self, name, handler, restricted):
        self.assertEqual((name, restricted), ("qbx_capture", True))
        self.handler = handler

    def command(self, player, *args):
        self.handler(player, self.server.table_from(args))

    def request(self, player, action):
        self.command(player, action)
        event, target, request_id = self.sent[-1]
        self.assertEqual((event, target), (PREFIX + "sample", player))
        return request_id

    def reply(self, player, request_id, *coordinates):
        self.server.globals().source = str(player)
        self.server_events[PREFIX + "result"](request_id, *coordinates)

    def sample(self, player, action):
        request_id = self.request(player, action)
        self.client.globals().source = 65535
        self.client_events[PREFIX + "sample"](request_id)
        event, *payload = self.returned.pop()
        self.assertEqual(event, PREFIX + "result")
        self.reply(player, *payload)

    def captures(self):
        envelope = json.loads(self.file)
        self.assertEqual(set(envelope), {"version", "captures"})
        self.assertEqual(envelope["version"], 1)
        return envelope["captures"]

    def test_interleaved_players_and_write_retry(self):
        self.command(1, "start")
        self.command(2, "start")
        corners = []
        for index in range(3):
            self.xyz["x"] += index
            self.xyz["y"] -= index * index
            self.sample(1, "add")
            corners.append(self.xyz.copy())
            self.xyz["x"] += 10
            self.sample(2, "add")
        self.sample(1, "add")
        self.command(1, "undo")
        self.command(2, "cancel")
        self.sample(2, "point")
        original = self.file
        self.writable = False
        self.command(1, "finish")
        self.assertEqual(self.file, original)
        self.writable = True
        self.command(1, "finish")
        point, polygon = self.captures()
        self.assertEqual(point["point"], dict(self.xyz, heading=270.875))
        self.assertEqual(polygon["corners"], corners)
        self.assertEqual((point["kind"], polygon["kind"]), ("point", "polygon"))
        self.assertEqual((point["playerSource"], polygon["playerSource"]), (2, 1))
        self.assertNotEqual(point["sessionId"], polygon["sessionId"])
        self.assertNotEqual(point["id"], polygon["id"])
        self.assertEqual(polygon["capturedAt"], self.now)

        # Feed the exact SaveResourceFile bytes into the extension's reader and Lua formatter.
        editor = subprocess.run(
            ["node", "-e", """
                const { parsePlacementJournal, placementLua } = require('./src/placementCaptureFormat.ts');
                const entries = parsePlacementJournal(require('node:fs').readFileSync(0, 'utf8'));
                process.stdout.write(JSON.stringify(entries.map(entry => [entry.id, placementLua(entry)])));
            """],
            cwd=RESOURCE.parents[1], input=self.file, text=True, capture_output=True, check=True,
        )
        formatted = json.loads(editor.stdout)
        self.assertEqual(formatted[0], [point["id"], f"vec4({self.xyz['x']}, {self.xyz['y']}, 4.25, 270.875)"])
        lines = [f"    vec3({corner['x']}, {corner['y']}, {corner['z']})," for corner in corners]
        self.assertEqual(formatted[1], [polygon["id"], "\n".join(["{", *lines, "}"])])

    def test_command_and_response_permissions(self):
        for player in (0, 3, 99):
            self.command(player, "point")
        self.assertEqual(self.sent, [])
        self.command(1, "point", "another-file.json")
        self.assertEqual(self.sent[-1][0], PREFIX + "message")
        one = self.request(1, "point")
        two = self.request(2, "point")
        self.reply(1, two, 1, 2, 3, 45)
        self.allowed.remove(1)
        self.reply(1, one, 1, 2, 3, 45)
        self.assertIsNone(self.file)
        self.reply(2, two, 1, 2, 3, 45)
        self.reply(2, two, 4, 5, 6, 90)
        self.assertEqual(len(self.captures()), 1)
        self.assertEqual(self.captures()[0]["point"]["x"], 1)

    def test_expired_canceled_and_reused_source(self):
        self.sample(1, "point")
        first = self.captures()[0]
        stale = self.request(1, "point")
        self.now += 10
        self.reply(1, stale, 1, 2, 3, 90)
        self.command(1, "start")
        canceled = self.request(1, "add")
        self.command(1, "cancel")
        self.command(1, "start")
        pending = self.request(1, "add")
        self.reply(1, canceled, 1, 2, 3, 90)
        self.server.globals().source = "1"
        self.server_events["playerDropped"]()
        new = self.request(1, "point")
        self.reply(1, pending, 1, 2, 3, 90)
        self.reply(1, new, 7, 8, 9, 0)
        captures = self.captures()
        self.assertEqual(len(captures), 2)
        self.assertNotEqual(captures[1]["sessionId"], first["sessionId"])
        self.assertEqual(captures[1]["point"]["x"], 7)

    def test_limits_and_restart(self):
        for bad in (float("nan"), float("inf"), -100001, 100001, "3"):
            self.reply(1, self.request(1, "point"), bad, 0, 0, 90)
        self.reply(1, self.request(1, "point"), 1, 2, 3, 360)
        self.reply(1, self.request(1, "point"), 1, 2, 3, 90, "extra")
        self.command(1, "start")
        self.command(1, "finish")
        self.assertIsNone(self.file)
        for x in range(128):
            self.reply(1, self.request(1, "add"), x, x % 2, 0, 90)
        self.command(1, "add")
        self.assertEqual(self.sent[-1][0], PREFIX + "message")
        self.command(1, "finish")
        polygon = self.captures()[0]
        self.assertEqual(len(polygon["corners"]), 128)
        self.load_server()
        self.sample(1, "point")
        self.assertEqual(self.captures()[0], polygon)
        self.assertNotEqual(self.captures()[1]["sessionId"], polygon["sessionId"])
        for x in range(32):
            self.reply(2, self.request(2, "point"), x, 0, 0, 90)
        self.assertEqual([entry["point"]["x"] for entry in self.captures()], list(range(32)))

    def test_preserve_invalid_journals(self):
        self.sample(1, "point")
        record = self.captures()[0]
        mixed = dict(record, id="different", playerSource=2)
        for invalid in (
            "truncated{", '{"version":2,"captures":[]}',
            json.dumps({"version": 1, "captures": [record, record]}),
            json.dumps({"version": 1, "captures": [record, mixed]}),
        ):
            self.file = invalid
            self.load_server()
            self.sample(1, "point")
            self.assertEqual(self.file, invalid)
            self.assertIn("Cannot read", self.sent[-1][2])


if __name__ == "__main__":
    unittest.main()
