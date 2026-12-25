# Trace a FiveM convar

Save your Lua or configuration file, put the cursor on a literal convar name, then run **FiveM: Open Convar Explorer**. You can also start from the Command Palette and search by name. When the workspace has more than one server configuration, choose the entry configuration for the server you want to inspect.

For example, a server might load its garage settings this way:

```cfg
# server.cfg
exec garage.cfg
```

```cfg
# garage.cfg
setr garage:limit 12
```

A client read of `GetConvarInt('garage:limit', 8)` shows the fallback of 8, the assignment of 12, and the source of each. Select a row to jump to a declaration or read. **Refresh** rereads the saved files. **Choose configuration** switches the entry point.

The explorer follows local `exec` includes in order and identifies earlier assignments overridden by later lines. It marks client reads of server-only settings when the inspected configuration and script side establish that mismatch. Inspection notes identify missing includes and other limits. Values shown are from saved files. Common credential settings are masked in the picker.
