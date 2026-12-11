"""SQLite database for persistent station tracking and packet logging."""

import aiosqlite
import time
import json
import logging
from server.rf_evidence import classify_station
from pathlib import Path
from typing import Optional, List, Dict, Any

logger = logging.getLogger("propview.database")

SCHEMA = """
CREATE TABLE IF NOT EXISTS stations (
    callsign TEXT NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('rf', 'aprs_is')),
    first_heard REAL NOT NULL,
    last_heard REAL NOT NULL,
    packet_count INTEGER DEFAULT 1,
    latitude REAL,
    longitude REAL,
    symbol_table TEXT DEFAULT '/',
    symbol_code TEXT DEFAULT '-',
    last_comment TEXT DEFAULT '',
    last_path TEXT DEFAULT '',
    last_port_name TEXT DEFAULT '',
    last_raw TEXT DEFAULT '',
    distance_km REAL,
    heading REAL,
    PRIMARY KEY (callsign, source)
);

CREATE TABLE IF NOT EXISTS packets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp REAL NOT NULL,
    source TEXT NOT NULL,
    from_call TEXT NOT NULL,
    to_call TEXT DEFAULT '',
    path TEXT DEFAULT '',
    raw TEXT NOT NULL,
    packet_type TEXT DEFAULT '',
    latitude REAL,
    longitude REAL,
    port_name TEXT DEFAULT '',
    digipeated_by_me INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp REAL NOT NULL,
    direction TEXT NOT NULL CHECK(direction IN ('rx', 'tx')),
    from_call TEXT NOT NULL,
    to_call TEXT NOT NULL,
    text TEXT DEFAULT '',
    message_id TEXT DEFAULT '',
    source TEXT DEFAULT '',
    acked INTEGER DEFAULT 0,
    rejected INTEGER DEFAULT 0,
    dedupe_key TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS message_contacts (
    callsign TEXT PRIMARY KEY,
    display_name TEXT DEFAULT '',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    last_used REAL
);

CREATE TABLE IF NOT EXISTS propagation_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp REAL NOT NULL,
    rf_station_count INTEGER NOT NULL,
    max_distance_km REAL,
    avg_distance_km REAL,
    unique_stations_1h INTEGER,
    unique_stations_6h INTEGER,
    unique_stations_24h INTEGER
);

CREATE TABLE IF NOT EXISTS ducting_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp REAL NOT NULL,
    ducting_index REAL,
    pressure_mb REAL,
    pressure_trend REAL,
    temp_f REAL,
    humidity REAL,
    inversion_detected INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS replay_alerts (
    timestamp REAL NOT NULL,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (timestamp, type)
);

CREATE TABLE IF NOT EXISTS path_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp REAL NOT NULL,
    callsign TEXT NOT NULL,
    distance_km REAL,
    heading REAL,
    path TEXT DEFAULT '',
    port_name TEXT DEFAULT '',
    hop_count INTEGER DEFAULT 0,
    is_direct INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS first_heard_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp REAL NOT NULL,
    callsign TEXT NOT NULL,
    source TEXT NOT NULL,
    distance_km REAL,
    heading REAL,
    latitude REAL,
    longitude REAL,
    path TEXT DEFAULT '',
    port_name TEXT DEFAULT '',
    hop_count INTEGER DEFAULT 0,
    is_direct INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_stations_source ON stations(source);
CREATE INDEX IF NOT EXISTS idx_stations_last_heard ON stations(last_heard);
CREATE INDEX IF NOT EXISTS idx_packets_timestamp ON packets(timestamp);
CREATE INDEX IF NOT EXISTS idx_packets_source ON packets(source);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_dedupe ON messages(dedupe_key) WHERE dedupe_key != '';
CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(timestamp);
CREATE INDEX IF NOT EXISTS idx_messages_contact ON messages(from_call, to_call);
CREATE INDEX IF NOT EXISTS idx_message_contacts_last_used ON message_contacts(last_used);
CREATE INDEX IF NOT EXISTS idx_propagation_timestamp ON propagation_log(timestamp);
CREATE INDEX IF NOT EXISTS idx_ducting_timestamp ON ducting_log(timestamp);
CREATE INDEX IF NOT EXISTS idx_path_history_callsign ON path_history(callsign);
CREATE INDEX IF NOT EXISTS idx_path_history_timestamp ON path_history(timestamp);
CREATE INDEX IF NOT EXISTS idx_path_history_timestamp_direct ON path_history(timestamp, is_direct);
CREATE INDEX IF NOT EXISTS idx_first_heard_timestamp ON first_heard_log(timestamp);
"""


class Database:
    def __init__(self, db_path: str):
        self.db_path = db_path
        self.db: Optional[aiosqlite.Connection] = None

    async def initialize(self):
        """Create database and tables."""
        self.db = await aiosqlite.connect(self.db_path)
        self.db.row_factory = aiosqlite.Row
        await self.db.execute("PRAGMA journal_mode=WAL")
        await self.db.execute("PRAGMA busy_timeout=5000")
        await self.db.executescript(SCHEMA)
        await self._migrate_schema()
        await self.db.execute("CREATE INDEX IF NOT EXISTS idx_packets_port_timestamp ON packets(port_name, timestamp)")
        await self.db.execute("CREATE INDEX IF NOT EXISTS idx_path_call_time ON path_history(callsign, timestamp DESC)")
        await self.db.execute("CREATE INDEX IF NOT EXISTS idx_path_port_time ON path_history(port_name, timestamp DESC)")
        await self.db.commit()
        logger.info(f"Database initialized at {self.db_path}")

    async def _migrate_schema(self):
        """Add columns introduced after earlier database versions."""
        cursor = await self.db.execute("PRAGMA table_info(first_heard_log)")
        columns = {row["name"] for row in await cursor.fetchall()}
        additions = {
            "path": "ALTER TABLE first_heard_log ADD COLUMN path TEXT DEFAULT ''",
            "port_name": "ALTER TABLE first_heard_log ADD COLUMN port_name TEXT DEFAULT ''",
            "hop_count": "ALTER TABLE first_heard_log ADD COLUMN hop_count INTEGER DEFAULT 0",
            "is_direct": "ALTER TABLE first_heard_log ADD COLUMN is_direct INTEGER DEFAULT 0",
        }
        for name, statement in additions.items():
            if name not in columns:
                await self.db.execute(statement)
        for table, table_additions in {
            "stations": {
                "last_port_name": "ALTER TABLE stations ADD COLUMN last_port_name TEXT DEFAULT ''",
            },
            "packets": {
                "port_name": "ALTER TABLE packets ADD COLUMN port_name TEXT DEFAULT ''",
                "digipeated_by_me": "ALTER TABLE packets ADD COLUMN digipeated_by_me INTEGER DEFAULT 0",
            },
            "path_history": {
                "latitude": "ALTER TABLE path_history ADD COLUMN latitude REAL",
                "longitude": "ALTER TABLE path_history ADD COLUMN longitude REAL",
                "receiver_latitude": "ALTER TABLE path_history ADD COLUMN receiver_latitude REAL",
                "receiver_longitude": "ALTER TABLE path_history ADD COLUMN receiver_longitude REAL",
                "symbol_table": "ALTER TABLE path_history ADD COLUMN symbol_table TEXT",
                "symbol_code": "ALTER TABLE path_history ADD COLUMN symbol_code TEXT",
                "port_name": "ALTER TABLE path_history ADD COLUMN port_name TEXT DEFAULT ''",
            },
        }.items():
            cursor = await self.db.execute(f"PRAGMA table_info({table})")
            table_columns = {row["name"] for row in await cursor.fetchall()}
            for name, statement in table_additions.items():
                if name not in table_columns:
                    await self.db.execute(statement)
        await self.db.execute(
            """DELETE FROM first_heard_log
               WHERE id NOT IN (
                   SELECT MIN(id)
                   FROM first_heard_log
                   GROUP BY UPPER(callsign), source
               )"""
        )
        await self.db.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_first_heard_unique_station ON first_heard_log(UPPER(callsign), source)"
        )

    async def close(self):
        if self.db:
            await self.db.close()

    async def commit(self):
        if self.db:
            await self.db.commit()

    # ── Station operations ──────────────────────────────────────────

    async def upsert_station(
        self,
        callsign: str,
        source: str,
        latitude: Optional[float] = None,
        longitude: Optional[float] = None,
        symbol_table: str = "/",
        symbol_code: str = "-",
        comment: str = "",
        path: str = "",
        port_name: str = "",
        raw: str = "",
        distance_km: Optional[float] = None,
        heading: Optional[float] = None,
        commit: bool = True,
    ) -> Dict[str, Any]:
        """Insert or update a station record. Returns the station dict."""
        now = time.time()
        cursor = await self.db.execute(
            """INSERT INTO stations
            (callsign, source, first_heard, last_heard, packet_count, latitude, longitude,
             symbol_table, symbol_code, last_comment, last_path, last_port_name, last_raw, distance_km, heading)
            VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(callsign, source) DO UPDATE SET
              last_heard=excluded.last_heard, packet_count=stations.packet_count+1,
              latitude=COALESCE(excluded.latitude, stations.latitude),
              longitude=COALESCE(excluded.longitude, stations.longitude),
              symbol_table=CASE WHEN excluded.latitude IS NOT NULL THEN excluded.symbol_table ELSE stations.symbol_table END,
              symbol_code=CASE WHEN excluded.latitude IS NOT NULL THEN excluded.symbol_code ELSE stations.symbol_code END,
              last_comment=CASE WHEN excluded.last_comment!='' THEN excluded.last_comment ELSE stations.last_comment END,
              last_path=excluded.last_path, last_port_name=excluded.last_port_name, last_raw=excluded.last_raw,
              distance_km=COALESCE(excluded.distance_km, stations.distance_km),
              heading=COALESCE(excluded.heading, stations.heading)""",
            (callsign, source, now, now, latitude, longitude, symbol_table, symbol_code,
             comment, path, port_name, raw, distance_km, heading))
        await cursor.close()
        if commit:
            await self.db.commit()

        # SQLite versions before 3.35 do not support RETURNING.  Bullseye
        # ships 3.34, so fetch the completed UPSERT in a separate statement.
        cursor = await self.db.execute(
            "SELECT * FROM stations WHERE callsign = ? AND source = ?",
            (callsign, source),
        )
        row = await cursor.fetchone()
        await cursor.close()
        return classify_station(dict(row)) if row else {}

    async def get_stations(
        self,
        source: Optional[str] = None,
        since: Optional[float] = None,
        max_distance: Optional[float] = None,
    ) -> List[Dict[str, Any]]:
        """Get stations with optional filters."""
        query = "SELECT * FROM stations WHERE 1=1"
        params = []

        if source:
            query += " AND source = ?"
            params.append(source)
        if since:
            query += " AND last_heard >= ?"
            params.append(since)
        if max_distance is not None:
            query += " AND (distance_km IS NULL OR distance_km <= ?)"
            params.append(max_distance)

        query += " ORDER BY last_heard DESC"

        cursor = await self.db.execute(query, params)
        rows = await cursor.fetchall()
        return [classify_station(dict(r)) for r in rows]

    async def get_station(self, callsign: str, source: str) -> Optional[Dict[str, Any]]:
        cursor = await self.db.execute(
            "SELECT * FROM stations WHERE callsign = ? AND source = ?",
            (callsign, source),
        )
        row = await cursor.fetchone()
        return classify_station(dict(row)) if row else None

    async def delete_old_stations(self, max_age: float):
        """Remove stations not heard within max_age seconds."""
        cutoff = time.time() - max_age
        await self.db.execute("DELETE FROM stations WHERE last_heard < ?", (cutoff,))
        await self.db.commit()

    async def delete_station(self, callsign: str, source: str) -> bool:
        """Remove one station record. Returns True when a row was deleted."""
        cursor = await self.db.execute(
            "DELETE FROM stations WHERE callsign = ? AND source = ?",
            (callsign, source),
        )
        await self.db.commit()
        return cursor.rowcount > 0

    async def get_max_rf_distance(self) -> float:
        cursor = await self.db.execute(
            "SELECT MAX(distance_km) FROM stations WHERE source = 'rf' AND distance_km IS NOT NULL"
        )
        row = await cursor.fetchone()
        return float(row[0]) if row and row[0] is not None else 0.0

    async def get_rf_station_count(self, since: Optional[float] = None) -> int:
        query = "SELECT COUNT(*) FROM stations WHERE source = 'rf'"
        params = []
        if since:
            query += " AND last_heard >= ?"
            params.append(since)
        cursor = await self.db.execute(query, params)
        row = await cursor.fetchone()
        return row[0] if row else 0

    # ── Packet operations ───────────────────────────────────────────

    async def log_packet(
        self,
        source: str,
        from_call: str,
        to_call: str = "",
        path: str = "",
        raw: str = "",
        packet_type: str = "",
        latitude: Optional[float] = None,
        longitude: Optional[float] = None,
        port_name: str = "",
        digipeated_by_me: bool = False,
        commit: bool = True,
    ):
        now = time.time()
        await self.db.execute(
            """INSERT INTO packets
               (timestamp, source, from_call, to_call, path, raw, packet_type, latitude, longitude, port_name, digipeated_by_me)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                now, source, from_call, to_call, path, raw, packet_type, latitude,
                longitude, port_name, 1 if digipeated_by_me else 0,
            ),
        )
        if commit:
            await self.db.commit()

    async def get_recent_packets(
        self, limit: int = 100, source: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        query = "SELECT * FROM packets"
        params = []
        if source:
            query += " WHERE source = ?"
            params.append(source)
        query += " ORDER BY timestamp DESC LIMIT ?"
        params.append(limit)

        cursor = await self.db.execute(query, params)
        rows = await cursor.fetchall()
        return [dict(r) for r in rows]

    async def delete_old_packets(self, max_age: float):
        cutoff = time.time() - max_age
        await self.db.execute("DELETE FROM packets WHERE timestamp < ?", (cutoff,))
        await self.db.commit()

    # ── Propagation log ─────────────────────────────────────────────

    async def add_message(
        self,
        direction: str,
        from_call: str,
        to_call: str,
        text: str = "",
        message_id: str = "",
        source: str = "",
        acked: bool = False,
        rejected: bool = False,
        dedupe_key: str = "",
        timestamp: Optional[float] = None,
        commit: bool = True,
    ) -> Optional[Dict[str, Any]]:
        """Persist a message. Returns None if a dedupe key already exists."""
        now = timestamp or time.time()
        cursor = await self.db.execute(
            """INSERT OR IGNORE INTO messages
               (timestamp, direction, from_call, to_call, text, message_id, source, acked, rejected, dedupe_key)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                now,
                direction,
                from_call,
                to_call,
                text,
                message_id,
                source,
                1 if acked else 0,
                1 if rejected else 0,
                dedupe_key,
            ),
        )
        if commit:
            await self.db.commit()
        if cursor.rowcount == 0:
            return None

        row = await self.db.execute("SELECT * FROM messages WHERE id = ?", (cursor.lastrowid,))
        result = await row.fetchone()
        return self._message_row_to_dict(result) if result else None

    async def get_recent_messages(self, limit: int = 100) -> List[Dict[str, Any]]:
        cursor = await self.db.execute(
            "SELECT * FROM messages ORDER BY timestamp DESC, id DESC LIMIT ?",
            (limit,),
        )
        rows = await cursor.fetchall()
        return [self._message_row_to_dict(r) for r in rows]

    async def update_message_status(
        self,
        to_call: str,
        message_id: str,
        acked: bool = False,
        rejected: bool = False,
    ):
        field = "acked" if acked else "rejected"
        await self.db.execute(
            f"""UPDATE messages SET {field} = 1
                WHERE direction = 'tx'
                  AND UPPER(to_call) = ?
                  AND message_id = ?""",
            ((to_call or "").upper(), message_id),
        )
        await self.db.commit()

    async def clear_messages(self):
        await self.db.execute("DELETE FROM messages")
        await self.db.commit()

    async def clear_message_conversation(self, callsign: str) -> int:
        call = (callsign or "").strip().upper()
        if not call:
            return 0
        cursor = await self.db.execute(
            "DELETE FROM messages WHERE UPPER(from_call) = ? OR UPPER(to_call) = ?",
            (call, call),
        )
        await self.db.commit()
        return cursor.rowcount

    async def delete_old_messages(self, max_age: float):
        cutoff = time.time() - max_age
        await self.db.execute("DELETE FROM messages WHERE timestamp < ?", (cutoff,))
        await self.db.commit()

    @staticmethod
    def _message_row_to_dict(row: aiosqlite.Row) -> Dict[str, Any]:
        data = dict(row)
        data["from"] = data.pop("from_call")
        data["to"] = data.pop("to_call")
        data["acked"] = bool(data.get("acked"))
        data["rejected"] = bool(data.get("rejected"))
        return data

    async def upsert_message_contact(
        self,
        callsign: str,
        display_name: str = "",
        last_used: Optional[float] = None,
    ) -> Optional[Dict[str, Any]]:
        call = (callsign or "").strip().upper()
        if not call:
            return None
        now = time.time()
        await self.db.execute(
            """INSERT INTO message_contacts (callsign, display_name, created_at, updated_at, last_used)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(callsign) DO UPDATE SET
                   display_name = COALESCE(NULLIF(excluded.display_name, ''), message_contacts.display_name),
                   updated_at = excluded.updated_at,
                   last_used = COALESCE(excluded.last_used, message_contacts.last_used)""",
            (call, display_name, now, now, last_used),
        )
        await self.db.commit()
        return await self.get_message_contact(call)

    async def get_message_contacts(self) -> List[Dict[str, Any]]:
        cursor = await self.db.execute(
            """SELECT * FROM message_contacts
               ORDER BY COALESCE(last_used, updated_at, created_at) DESC, callsign ASC"""
        )
        rows = await cursor.fetchall()
        return [dict(r) for r in rows]

    async def get_message_contact(self, callsign: str) -> Optional[Dict[str, Any]]:
        cursor = await self.db.execute(
            "SELECT * FROM message_contacts WHERE callsign = ?",
            ((callsign or "").strip().upper(),),
        )
        row = await cursor.fetchone()
        return dict(row) if row else None

    async def delete_message_contact(self, callsign: str) -> bool:
        cursor = await self.db.execute(
            "DELETE FROM message_contacts WHERE callsign = ?",
            ((callsign or "").strip().upper(),),
        )
        await self.db.commit()
        return cursor.rowcount > 0

    async def log_propagation(
        self,
        rf_count: int,
        max_dist: Optional[float],
        avg_dist: Optional[float],
        unique_1h: int,
        unique_6h: int,
        unique_24h: int,
        commit: bool = True,
    ):
        now = time.time()
        await self.db.execute(
            """INSERT INTO propagation_log
               (timestamp, rf_station_count, max_distance_km, avg_distance_km,
                unique_stations_1h, unique_stations_6h, unique_stations_24h)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (now, rf_count, max_dist, avg_dist, unique_1h, unique_6h, unique_24h),
        )
        if commit:
            await self.db.commit()

    async def get_propagation_history(self, hours: int = 24) -> List[Dict[str, Any]]:
        cutoff = time.time() - (hours * 3600)
        cursor = await self.db.execute(
            "SELECT * FROM propagation_log WHERE timestamp >= ? ORDER BY timestamp ASC",
            (cutoff,),
        )
        rows = await cursor.fetchall()
        return [dict(r) for r in rows]

    async def log_replay_alerts(self, alerts):
        await self.db.executemany(
            "INSERT OR IGNORE INTO replay_alerts (timestamp, type, payload) VALUES (?, ?, ?)",
            [(alert["timestamp"], alert["type"], json.dumps(alert)) for alert in alerts],
        )
        await self.db.commit()

    async def get_replay_alerts(self):
        cursor = await self.db.execute(
            "SELECT payload FROM replay_alerts ORDER BY timestamp DESC, type LIMIT 100"
        )
        return [json.loads(row["payload"]) for row in await cursor.fetchall()]

    async def get_replay_data(self, start, end, limit):
        cursor = await self.db.execute(
            """SELECT timestamp, callsign, path, hop_count, is_direct, latitude, longitude,
                      receiver_latitude, receiver_longitude, symbol_table, symbol_code
               FROM path_history WHERE timestamp BETWEEN ? AND ?
                   AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180
                   AND (latitude != 0 OR longitude != 0)
               ORDER BY timestamp, id LIMIT ?""",
            (start, end, limit + 1),
        )
        observations = [dict(row) for row in await cursor.fetchall()]
        cursor = await self.db.execute(
            """SELECT timestamp, max_distance_km, rf_station_count FROM propagation_log
               WHERE timestamp BETWEEN ? AND ? ORDER BY timestamp, id""",
            (start, end),
        )
        return observations, [dict(row) for row in await cursor.fetchall()]

    # ── Statistics ──────────────────────────────────────────────────

    async def get_stats(self) -> Dict[str, Any]:
        now = time.time()
        stats = {}

        for label, seconds in [("1h", 3600), ("6h", 21600), ("24h", 86400)]:
            cutoff = now - seconds
            cursor = await self.db.execute(
                "SELECT COUNT(*) FROM stations WHERE source = 'rf' AND last_heard >= ?",
                (cutoff,),
            )
            row = await cursor.fetchone()
            stats[f"rf_stations_{label}"] = row[0] if row else 0

            cursor = await self.db.execute(
                "SELECT COUNT(*) FROM stations WHERE source = 'aprs_is' AND last_heard >= ?",
                (cutoff,),
            )
            row = await cursor.fetchone()
            stats[f"is_stations_{label}"] = row[0] if row else 0

        # Max and avg distance for RF stations
        cursor = await self.db.execute(
            """SELECT MAX(distance_km), AVG(distance_km) FROM stations
               WHERE source = 'rf' AND distance_km IS NOT NULL AND last_heard >= ?""",
            (now - 3600,),
        )
        row = await cursor.fetchone()
        stats["max_distance_km"] = round(row[0], 1) if row and row[0] else 0
        stats["avg_distance_km"] = round(row[1], 1) if row and row[1] else 0

        # Total packets
        cursor = await self.db.execute("SELECT COUNT(*) FROM packets")
        row = await cursor.fetchone()
        stats["total_packets"] = row[0] if row else 0

        return stats

    # ── Ducting log ─────────────────────────────────────────────────

    async def log_ducting(
        self,
        ducting_index: float,
        pressure_mb: Optional[float],
        pressure_trend: Optional[float],
        temp_f: Optional[float],
        humidity: Optional[float],
        inversion_detected: bool = False,
    ):
        now = time.time()
        await self.db.execute(
            """INSERT INTO ducting_log
               (timestamp, ducting_index, pressure_mb, pressure_trend, temp_f, humidity, inversion_detected)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (now, ducting_index, pressure_mb, pressure_trend, temp_f, humidity, 1 if inversion_detected else 0),
        )
        await self.db.commit()

    async def get_ducting_history(self, hours: int = 24) -> List[Dict[str, Any]]:
        cutoff = time.time() - (hours * 3600)
        cursor = await self.db.execute(
            "SELECT * FROM ducting_log WHERE timestamp >= ? ORDER BY timestamp ASC",
            (cutoff,),
        )
        rows = await cursor.fetchall()
        return [dict(r) for r in rows]

    # ── Path history ────────────────────────────────────────────────

    async def log_path_event(
        self,
        callsign: str,
        distance_km: Optional[float],
        heading: Optional[float],
        path: str = "",
        port_name: str = "",
        hop_count: int = 0,
        is_direct: bool = False,
        commit: bool = True,
        latitude: Optional[float] = None,
        longitude: Optional[float] = None,
        receiver_latitude: Optional[float] = None,
        receiver_longitude: Optional[float] = None,
        symbol_table: Optional[str] = None,
        symbol_code: Optional[str] = None,
    ):
        now = time.time()
        await self.db.execute(
            """INSERT INTO path_history
               (timestamp, callsign, distance_km, heading, path, port_name, hop_count, is_direct, latitude, longitude,
                receiver_latitude, receiver_longitude, symbol_table, symbol_code)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (now, callsign, distance_km, heading, path, port_name, hop_count, int(is_direct), latitude, longitude,
             receiver_latitude, receiver_longitude, symbol_table, symbol_code),
        )
        if commit:
            await self.db.commit()

    async def get_path_history(self, callsign: str, hours: int = 24) -> List[Dict[str, Any]]:
        cutoff = time.time() - (hours * 3600)
        cursor = await self.db.execute(
            """SELECT * FROM path_history
               WHERE callsign = ? AND timestamp >= ?
               ORDER BY timestamp ASC""",
            (callsign, cutoff),
        )
        rows = await cursor.fetchall()
        return [dict(r) for r in rows]

    async def get_all_path_history(self, hours: int = 24) -> List[Dict[str, Any]]:
        cutoff = time.time() - (hours * 3600)
        cursor = await self.db.execute(
            "SELECT * FROM path_history WHERE timestamp >= ? ORDER BY timestamp ASC",
            (cutoff,),
        )
        rows = await cursor.fetchall()
        return [dict(r) for r in rows]

    # ── First heard log ─────────────────────────────────────────────

    async def log_first_heard(
        self,
        callsign: str,
        source: str,
        distance_km: Optional[float],
        heading: Optional[float],
        latitude: Optional[float],
        longitude: Optional[float],
        path: str = "",
        port_name: str = "",
        hop_count: int = 0,
        is_direct: bool = False,
        commit: bool = True,
    ) -> bool:
        callsign = (callsign or "").strip().upper()
        source = (source or "").strip().lower()
        if not callsign or source not in {"rf", "aprs_is"}:
            return False
        now = time.time()
        cursor = await self.db.execute(
            """INSERT OR IGNORE INTO first_heard_log
               (timestamp, callsign, source, distance_km, heading, latitude, longitude, path, port_name, hop_count, is_direct)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (now, callsign, source, distance_km, heading, latitude, longitude, path, port_name, hop_count, 1 if is_direct else 0),
        )
        if commit:
            await self.db.commit()
        return cursor.rowcount > 0

    async def get_first_heard_log(self, hours: int = 24, direct_only: bool = False) -> List[Dict[str, Any]]:
        cutoff = time.time() - (hours * 3600)
        query = "SELECT * FROM first_heard_log WHERE timestamp >= ?"
        params = [cutoff]
        if direct_only:
            query += " AND source = 'rf' AND is_direct = 1"
        query += " ORDER BY timestamp DESC"
        cursor = await self.db.execute(
            query,
            params,
        )
        rows = await cursor.fetchall()
        result = []
        for row in rows:
            item = dict(row)
            item["is_direct"] = bool(item.get("is_direct"))
            result.append(item)
        return result

    async def is_station_known(self, callsign: str, source: str) -> bool:
        """Check if a station has ever been seen before."""
        callsign = (callsign or "").strip().upper()
        source = (source or "").strip().lower()
        cursor = await self.db.execute(
            "SELECT 1 FROM stations WHERE callsign = ? AND source = ?",
            (callsign, source),
        )
        row = await cursor.fetchone()
        if row is not None:
            return True
        cursor = await self.db.execute(
            "SELECT 1 FROM first_heard_log WHERE UPPER(callsign) = ? AND source = ?",
            (callsign, source),
        )
        row = await cursor.fetchone()
        return row is not None

    # ── Export helpers ──────────────────────────────────────────────

    async def export_stations(self, source: Optional[str] = None, hours: Optional[int] = None) -> List[Dict[str, Any]]:
        query = "SELECT * FROM stations WHERE 1=1"
        params = []
        if source:
            query += " AND source = ?"
            params.append(source)
        if hours:
            cutoff = time.time() - (hours * 3600)
            query += " AND last_heard >= ?"
            params.append(cutoff)
        query += " ORDER BY last_heard DESC"
        cursor = await self.db.execute(query, params)
        rows = await cursor.fetchall()
        return [dict(r) for r in rows]

    async def export_packets(self, hours: int = 24, source: Optional[str] = None) -> List[Dict[str, Any]]:
        cutoff = time.time() - (hours * 3600)
        query = "SELECT * FROM packets WHERE timestamp >= ?"
        params = [cutoff]
        if source:
            query += " AND source = ?"
            params.append(source)
        query += " ORDER BY timestamp DESC"
        cursor = await self.db.execute(query, params)
        rows = await cursor.fetchall()
        return [dict(r) for r in rows]

    async def export_propagation(self, hours: int = 24) -> List[Dict[str, Any]]:
        return await self.get_propagation_history(hours)

    async def rf_observations(self, hours=24, path_type="all", port="", latest=False):
        """RF evidence with time, path and position taken from the same reception."""
        clauses = ["timestamp >= ?"]
        params = [time.time() - hours * 3600]
        if path_type in ("direct", "relayed"):
            clauses.append("is_direct = ?")
            params.append(1 if path_type == "direct" else 0)
        if port:
            clauses.append("port_name = ?")
            params.append(port)
        where = " AND ".join(clauses)
        if latest:
            sql = f"""SELECT * FROM (SELECT *, ROW_NUMBER() OVER
                (PARTITION BY callsign ORDER BY (distance_km IS NOT NULL) DESC, timestamp DESC, id DESC) AS rn
                FROM path_history WHERE {where}) WHERE rn=1"""
        else:
            sql = f"SELECT * FROM path_history WHERE {where} ORDER BY timestamp, id"
        cursor = await self.db.execute(sql, params)
        return [dict(row) | {"source": "rf", "last_heard": row["timestamp"],
                "last_path": row["path"], "last_port_name": row["port_name"]}
                for row in await cursor.fetchall()]

    async def maintain_history(self, packet_days=7, history_days=30):
        """Roll up expired detail before deletion; station identity is retained."""
        cutoff = time.time() - history_days * 86400
        await self.db.execute("""CREATE TABLE IF NOT EXISTS rf_daily_summary (
            day TEXT, port_name TEXT, is_direct INTEGER, packet_count INTEGER,
            max_distance_km REAL, PRIMARY KEY(day, port_name, is_direct))""")
        await self.db.execute("""INSERT INTO rf_daily_summary
            SELECT date(timestamp,'unixepoch'), port_name, is_direct, COUNT(*), MAX(distance_km)
            FROM path_history WHERE timestamp < ? GROUP BY 1,2,3
            ON CONFLICT(day,port_name,is_direct) DO UPDATE SET
            packet_count=rf_daily_summary.packet_count+excluded.packet_count,
            max_distance_km=MAX(COALESCE(rf_daily_summary.max_distance_km,0),COALESCE(excluded.max_distance_km,0))""", (cutoff,))
        await self.db.execute("DELETE FROM packets WHERE timestamp < ?", (time.time()-packet_days*86400,))
        for table in ('path_history', 'propagation_log', 'ducting_log', 'replay_alerts'):
            await self.db.execute(f"DELETE FROM {table} WHERE timestamp < ?", (cutoff,))
        await self.db.commit()
        await self.db.execute("PRAGMA optimize")

    async def storage_status(self):
        page_count = (await (await self.db.execute('PRAGMA page_count')).fetchone())[0]
        page_size = (await (await self.db.execute('PRAGMA page_size')).fetchone())[0]
        free = (await (await self.db.execute('PRAGMA freelist_count')).fetchone())[0]
        row = await (await self.db.execute('SELECT MIN(timestamp), MAX(timestamp) FROM path_history')).fetchone()
        return {"size_bytes": page_count*page_size, "reusable_bytes": free*page_size,
                "oldest_observation": row[0], "latest_observation": row[1]}
