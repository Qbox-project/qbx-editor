# Check SQL queries in Lua

Open a resource’s Lua file or run **FiveM: Check SQL Queries**. Diagnostics from **Qbox SQL** appear under the query and in Problems. Put the cursor on a table or column in the string and press **F12** to open its declaration. For an unknown column, the definition link opens the owning table so you can check its available columns.

For example, given this migration:

```sql
CREATE TABLE garage_vehicles (id INTEGER PRIMARY KEY, plate VARCHAR(16));
```

The following call has two findings. The declared column is `plate`, and the one placeholder takes one argument:

```lua
local rows = MySQL.query.await(
    'SELECT vehicle_plate FROM garage_vehicles WHERE id = ?',
    { id, plate }
)
```

The checker reads literal qbxsql schema declarations and supported `CREATE TABLE` and `ALTER TABLE` statements in workspace SQL files. It recognizes common oxmysql and qbxsql calls, including supported PostgreSQL and SQLite forms. SQLite declarations belong to their resource. Changes to Lua queries, schemas and migrations update the editor findings.

Checking uses workspace source. Computed queries, ambiguous migrations and unknown tables can leave references unresolved. The checker reports a column or parameter mismatch when it can establish one from the available declarations and arguments.
