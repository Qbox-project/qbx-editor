# Inspect a OneSync entity

Run **FiveM: Install OneSync Inspector Companion** and choose the resources folder of your development server. Grant the appropriate developer principal the command ACE and start the resource. For a server using the admin group:

```cfg
add_ace group.admin command.qbx_inspect allow
ensure qbx_editor_inspect
```

In game, run:

```text
/qbx_inspect current clients=12,23 keys=garage:plate,locked
```

`current` selects your occupied vehicle or your ped. Use `aimed` for the networked ped or vehicle you are aiming at, or pass its numeric network ID. The optional `clients` list names up to two **server player IDs** to sample. The optional `keys` list selects up to eight literal entity state keys.

Open **FiveM: Open OneSync Entity Inspector**. If the companion is outside the workspace, choose the locally accessible or mapped `qbx_editor_inspect/snapshots.json`. Select the snapshot for your command. Compare visibility, network ID, model, observed owner and selected state values. The server supplies routing-bucket information. A client timeout, a disconnected client and a client reporting that it cannot see the entity have separate results.

Each snapshot records observations made during the request. Ownership and visibility can change between observations. The journal keeps up to 32 recent snapshots within 1 MiB. Requests capture scalar state values, including `false`; missing and unsupported values have separate labels.
