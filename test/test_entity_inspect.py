"""Offline OneSync companion tests. Run with Python 3, lupa (Lua 5.4) and Node 22.18+."""

import json
import subprocess
import unittest
from pathlib import Path

from lupa.lua54 import LuaRuntime, lua_type


RESOURCE = Path(__file__).resolve().parents[1] / "resources" / "qbx_editor_inspect"
PREFIX = "qbx_editor_inspect:"


def unpack(value):
    if lua_type(value) != "table":
        return value
    fields = dict(value.items())
    if all(isinstance(key, int) for key in fields):
        return [unpack(fields[i]) for i in range(1, len(fields) + 1)]
    return {key: unpack(item) for key, item in fields.items()}


def pack(runtime, value):
    if isinstance(value, (dict, list, tuple)):
        return runtime.table_from(value, recursive=True)
    return value


class InspectorTest(unittest.TestCase):
    def setUp(self):
        self.server, self.client = LuaRuntime(), LuaRuntime()
        self.now, self.timer = 1800000000, 0
        self.file, self.writable = None, True
        self.allowed, self.online = {10, 11}, {10, 11, 12, 23}
        self.sent, self.returned, self.timers, self.reads = [], [], [], []
        self.server_events, self.client_events = {}, {}
        self.vehicle, self.aim, self.networked, self.in_scope = 55, 55, True, True
        self.server_handle = 66
        self.states = {"locked": False, "garage:plate": "TEST", "nested": {"a": 1}}
        env = self.server.globals()
        env.GetCurrentResourceName = lambda: RESOURCE.name
        env.os.time = lambda: self.now
        env.GetGameTimer = lambda: self.timer
        env.SetTimeout = lambda ms, callback: self.timers.append((self.timer + ms, callback))
        env.GetPlayerName = lambda player: str(player) if int(player) in self.online else None
        env.IsPlayerAceAllowed = lambda player, ace: ace == "command.qbx_inspect" and int(player) in self.allowed
        env.GetPlayerRoutingBucket = lambda player: int(player) % 4
        env.GetEntityRoutingBucket = lambda entity: 0
        env.RegisterCommand = self.register_command
        env.RegisterNetEvent = self.server_events.__setitem__
        env.AddEventHandler = self.server_events.__setitem__
        env.TriggerClientEvent = lambda *args: self.sent.append(tuple(map(unpack, args)))
        env.LoadResourceFile = self.read_file
        env.SaveResourceFile = self.save_file
        env.json = self.server.table(
            encode=lambda value: json.dumps(unpack(value), ensure_ascii=False, allow_nan=False),
            decode=lambda raw: pack(self.server, json.loads(raw)),
        )
        env.NetworkGetEntityFromNetworkId = lambda net: self.server_handle if net == 88 else 0
        env.DoesEntityExist = lambda entity: entity == self.server_handle and entity != 0
        env.GetEntityType = lambda entity: 2
        env.GetEntityModel = lambda entity: -42
        env.NetworkGetNetworkIdFromEntity = lambda entity: 88
        env.NetworkGetEntityOwner = lambda entity: 10
        env.GetStateBagValue = lambda bag, key: self.read_state(self.server, bag, key)
        self.load_server()
        env = self.client.globals()
        env.RegisterNetEvent = self.client_events.__setitem__
        env.TriggerServerEvent = lambda *args: self.returned.append(tuple(map(unpack, args)))
        env.PlayerPedId = lambda: 21
        env.PlayerId = lambda: 2
        env.GetVehiclePedIsIn = lambda ped, last: self.vehicle
        # Lupa maps Python tuples to a single value by default. Use Lua's multiple returns for the aim native.
        env.mockAim = lambda: self.aim
        self.client.execute("function GetEntityPlayerIsFreeAimingAt() local e = mockAim() return e ~= 0, e end")
        env.NetworkGetEntityIsNetworked = lambda entity: self.networked
        env.NetworkDoesEntityExistWithNetworkId = lambda net: self.in_scope and net in (88, 89)
        env.NetworkGetEntityFromNetworkId = lambda net: 55 if net == 88 else 21
        env.DoesEntityExist = lambda entity: entity in (55, 21, 33)
        env.GetEntityType = lambda entity: {55: 2, 21: 1, 33: 3}[entity]
        env.GetEntityModel = lambda entity: -42
        env.NetworkGetNetworkIdFromEntity = lambda entity: 88 if entity == 55 else 89
        env.NetworkGetEntityOwner = lambda entity: 0
        env.GetPlayerServerId = lambda slot: 10 if slot == 0 else None
        env.GetStateBagValue = lambda bag, key: self.read_state(self.client, bag, key)
        for script in ("sample.lua", "client.lua"):
            self.client.execute((RESOURCE / script).read_text())

    def load_server(self):
        for script in ("sample.lua", "journal.lua", "server.lua"):
            self.server.execute((RESOURCE / script).read_text())

    def register_command(self, command, handler, restricted):
        self.assertEqual((command, restricted), ("qbx_inspect", True))
        self.handler = handler

    def read_state(self, runtime, bag, key):
        self.assertIn(bag, ("entity:88", "entity:89"))
        self.reads.append((runtime == self.server, key))
        if key == "nativeError":
            raise RuntimeError("native unavailable")
        return pack(runtime, self.states.get(key))

    def read_file(self, resource, path):
        self.assertEqual((resource, path), (RESOURCE.name, "snapshots.json"))
        return self.file

    def save_file(self, resource, path, raw, size):
        self.assertEqual((resource, path), (RESOURCE.name, "snapshots.json"))
        self.assertEqual(size, len(raw.encode("utf-8")))
        if self.writable:
            self.file = raw
        return self.writable

    def command(self, player, *args):
        self.handler(player, pack(self.server, args))

    def deliver(self, suffix, player, *payload):
        self.server.globals().source = str(player)
        self.server_events[PREFIX + suffix](*(pack(self.server, part) for part in payload))

    def send_client(self, event, source=65535):
        name, player, *payload = event
        self.client.globals().source = source
        self.client_events[name](*(pack(self.client, part) for part in payload))
        if source == 65535:
            reply, *data = self.returned.pop()
            self.deliver(reply.removeprefix(PREFIX), player, *data)

    def drop(self, player):
        self.online.discard(player)
        self.server.globals().source = str(player)
        self.server_events["playerDropped"]()

    def advance(self, seconds):
        self.now += seconds
        self.timer += seconds * 1000
        due = [callback for deadline, callback in self.timers if deadline <= self.timer]
        self.timers = [(deadline, callback) for deadline, callback in self.timers if deadline > self.timer]
        for callback in due:
            callback()

    def snapshots(self):
        data = json.loads(self.file)
        self.assertEqual(set(data), {"version", "snapshots"})
        self.assertEqual(data["version"], 1)
        return data["snapshots"]

    def test_selected_entity_and_two_peers(self):
        self.command(10, "current", "clients=12,23", "keys=locked,garage:plate,nested,missing,nativeError")
        select = self.sent.pop()
        self.assertEqual(select[:2], (PREFIX + "select", 10))
        self.send_client(select)
        first, second = self.sent
        self.in_scope = False
        self.send_client(second)
        self.assertIsNone(self.file)
        self.advance(1)
        self.in_scope = True
        self.send_client(first)
        snapshot, = self.snapshots()
        self.assertEqual((snapshot["networkId"], snapshot["selection"]), (88, "current"))
        self.assertEqual(snapshot["requestedAt"], self.now - 1)
        self.assertEqual(snapshot["completedAt"], self.now)
        visible, hidden = snapshot["clients"]
        self.assertEqual(visible["playerSource"], 12)
        self.assertEqual(visible["playerRoutingBucket"], 0)
        self.assertNotIn("routingBucket", visible)
        self.assertEqual(hidden, dict(playerSource=23, playerRoutingBucket=3, status="notVisible", sampledAt=self.now - 1))
        self.assertEqual(snapshot["server"]["routingBucket"], 0)
        for row in (visible, snapshot["server"]):
            self.assertEqual((row["owner"], row["model"], row["entityType"]), (10, 2**32 - 42, "vehicle"))
            self.assertEqual([x["status"] for x in row["state"]], ["value", "value", "unsupported", "missing", "unavailable"])
            self.assertEqual([x.get("value") for x in row["state"][:2]], [False, "TEST"])
            self.assertEqual([x["key"] for x in row["state"]], snapshot["keys"])
        self.assertEqual(len(self.reads), 2 * len(snapshot["keys"]))
        self.assertEqual(set(key for _, key in self.reads), set(snapshot["keys"]))

        # Exercise the editor's normal reader with the exact bytes emitted by SaveResourceFile.
        parsed = subprocess.run(
            ["node", "-e", """
                const { parseEntityJournal } = require('./src/entityInspectorFormat.ts');
                const entries = parseEntityJournal(require('node:fs').readFileSync(0, 'utf8'));
                process.stdout.write(JSON.stringify(entries));
            """],
            cwd=RESOURCE.parents[1], input=self.file, text=True, capture_output=True, check=True,
        )
        self.assertEqual(json.loads(parsed.stdout), [snapshot])

    def test_selection_modes_and_types(self):
        self.vehicle = 0
        self.command(10, "current", "clients=10")
        self.send_client(self.sent[-1])
        self.send_client(self.sent[-1])
        self.assertEqual(self.snapshots()[0]["clients"][0]["entityType"], "ped")
        self.assertEqual(self.snapshots()[0]["server"]["status"], "notVisible")
        self.command(10, "aimed")
        self.send_client(self.sent[-1])
        self.assertEqual(self.snapshots()[1]["selection"], "aimed")
        for self.aim, self.networked in ((0, True), (33, True), (55, False)):
            self.command(10, "aimed")
            self.send_client(self.sent[-1])
            self.assertIn("No networked", self.sent[-1][-1])
        self.server.globals().GetEntityType = lambda entity: 3
        self.command(10, "88")
        self.assertIn("vehicle or ped", self.sent[-1][-1])
        self.assertEqual(len(self.snapshots()), 2)

    def test_permissions_bounds_and_stale_replies(self):
        for sender in (0, 12, 202):
            self.command(sender, "88", "clients=12")
        self.assertEqual(self.sent, [])
        for args in ((), ("0",), ("65536",), ("../88",), ("88", "file=snapshots.json"),
                     ("88", "clients=10,11,12"), ("88", "clients=10,010"), ("88", "clients=0"),
                     ("88", "keys=a,"), ("88", "keys=a,,b"), ("88", "keys=a,a"), ("88", "keys=*"),
                     ("88", "keys=a/b"), ("88", "keys=" + "a" * 65), ("88", "keys=a,b,c,d,e,f,g,h,i"),
                     ("88", "clients=12", "clients=23")):
            self.command(10, *args)
            self.assertIn("Use /qbx_inspect", self.sent[-1][-1])
        self.command(10, "88", "clients=12", "keys=a")
        first = self.sent[-1]
        self.command(11, "88", "clients=12", "keys=b")
        second = self.sent[-1]
        self.send_client(first, source=12)
        self.assertEqual(self.returned, [])
        for bad in ({"status": "notVisible", "owner": 10}, {"status": "offline"},
                    {"status": "notVisible", "playerRoutingBucket": 7}, {"status": "visible"},
                    {"status": "visible", "entityType": "vehicle", "networkId": 88, "model": 1,
                     "state": [{"key": "other", "status": "value", "value": "x"}]}):
            self.deliver("result", 12, first[2], 88, bad)
        self.deliver("result", 12, first[2], 89, {"status": "notVisible"})
        self.deliver("result", 23, first[2], 88, {"status": "notVisible"})
        self.assertIsNone(self.file)
        self.send_client(second)
        self.allowed.remove(10)
        self.send_client(first)
        self.send_client(second)
        self.assertEqual([s["playerSource"] for s in self.snapshots()], [11])
        self.assertEqual(self.snapshots()[0]["keys"], ["b"])

    def test_disconnects_reused_sources_and_deadlines(self):
        self.command(10, "current", "clients=12,71")
        selection = self.sent[-1]
        self.drop(12)
        self.online.update((12, 71))
        self.send_client(selection)
        self.assertEqual([r["status"] for r in self.snapshots()[0]["clients"]], ["offline", "offline"])
        self.command(10, "88", "clients=12,23")
        stale = self.sent[-2]
        self.drop(12)
        self.online.add(12)
        self.send_client(stale)
        self.advance(10)
        self.assertEqual([r["status"] for r in self.snapshots()[1]["clients"]], ["offline", "timeout"])
        self.assertEqual(self.snapshots()[1]["clients"][1]["sampledAt"], self.now)
        self.command(10, "aimed")
        selection = self.sent[-1]
        self.drop(10)
        self.online.add(10)
        self.command(10, "88", "clients=12")
        fresh = self.sent[-1]
        self.send_client(selection)
        self.send_client(stale)
        self.send_client(fresh)
        self.command(10, "current")
        self.advance(10)
        self.assertIn("timed out", self.sent[-1][-1])
        self.assertEqual(len(self.snapshots()), 3)

    def test_deadlines_across_selection_and_net_id_reuse(self):
        self.command(10, "current", "clients=12,23")
        select = self.sent[-1]
        self.advance(8)
        self.send_client(select)
        first, second = self.sent[-2:]
        self.server_handle = 60
        self.advance(2)  # The expired selection timer cannot complete the observation phase.
        self.assertIsNone(self.file)
        self.send_client(first)
        self.timer += 8000  # Late response before the scheduled callback runs.
        self.now += 8
        self.send_client(second)
        self.assertEqual([r["status"] for r in self.snapshots()[0]["clients"]], ["unavailable", "timeout"])

    def test_persistence_bounded_scalars_and_restart(self):
        self.states.update({"long": "é" * 129, "text": "é" * 128, "large": float("inf"), "id": 2**53 + 1})
        self.server.globals().NetworkGetEntityOwner = lambda entity: -1
        self.command(10, "88", "keys=long,text,large,id")
        original, = self.snapshots()
        sample = original["server"]
        self.assertNotIn("owner", sample)
        self.assertEqual([entry["status"] for entry in sample["state"]], ["unsupported", "value", "unsupported", "unsupported"])
        self.load_server()
        self.writable = False
        self.command(10, "88")
        self.assertIn("Could not save", self.sent[-1][-1])
        self.writable = True
        self.command(10, "88")
        self.assertEqual(self.snapshots()[0], original)
        for _ in range(31):
            self.command(10, "88")
        snapshots = self.snapshots()
        self.assertEqual(len(snapshots), 32)
        self.assertEqual(len({s["id"] for s in snapshots}), 32)
        self.assertTrue(all(s["selection"] == "netId" and s["clients"] == s["keys"] == [] for s in snapshots))
        for bad in ("truncated{", '{"version":2,"snapshots":[]}', " " * (1024 * 1024 + 1),
                    json.dumps({"version": 1, "snapshots": [snapshots[0], snapshots[0]]}),
                    json.dumps({"version": 1, "snapshots": [dict(snapshots[0], server={"status": "invented"})]})):
            self.file = bad
            self.load_server()
            self.command(10, "88")
            self.assertEqual(self.file, bad)
            self.assertIn("Cannot read", self.sent[-1][-1])

    def test_journal_byte_limit_retains_latest_snapshot(self):
        keys = [f"field{i}" for i in range(8)]
        self.states.update({key: "\x01" * 256 for key in keys})
        for index in range(32):
            self.command(10, "88", "clients=12,23", "keys=" + ",".join(keys))
            first, second = self.sent[-2:]
            self.send_client(first)
            self.send_client(second)
            self.advance(1)
            self.assertLessEqual(len(self.file.encode()), 1024 * 1024)
        snapshots = self.snapshots()
        self.assertLess(len(snapshots), 32)
        self.assertEqual(snapshots[-1]["id"], second[2])


if __name__ == "__main__":
    unittest.main()
