"""Band Opening Alerts — detects propagation events and sends notifications."""

import asyncio
import logging
import time
import json
from datetime import datetime
from typing import Optional, Dict, Any, List
from dataclasses import dataclass

logger = logging.getLogger("propview.alerts")


@dataclass
class AlertConfig:
    """Alert thresholds and notification config."""
    enabled: bool = False
    anomaly_alert_enabled: bool = True
    sporadic_e_alert_enabled: bool = True
    # Per-meter thresholds
    my_min_stations: int = 3           # Direct-heard stations in 1h for My Station alert
    my_min_distance_km: float = 100.0  # Max direct distance for My Station alert
    regional_min_stations: int = 5     # All RF stations in 1h for Regional alert
    regional_min_distance_km: float = 100.0  # Max RF distance for Regional alert
    cooldown_seconds: int = 1800       # 30 min between alerts

    # Quiet hours (local time, HH:MM 24h)
    quiet_start: str = ""          # e.g. "22:00"
    quiet_end: str = ""            # e.g. "08:00"

    # Message notifications
    msg_notify_enabled: bool = False
    msg_discord_enabled: bool = False
    msg_email_enabled: bool = False
    msg_sms_enabled: bool = False

    # Discord webhook
    discord_enabled: bool = False
    discord_webhook_url: str = ""

    # Email (SMTP)
    email_enabled: bool = False
    email_smtp_server: str = ""
    email_smtp_port: int = 587
    email_from: str = ""
    email_to: str = ""
    email_password: str = ""

    # SMS via email gateway (e.g. 5551234567@tmomail.net)
    sms_enabled: bool = False
    sms_gateway_address: str = ""


class AlertManager:
    """Monitors propagation and sends band-opening alerts."""

    def __init__(self, config: AlertConfig, station_callsign: str = ""):
        self.config = config
        self.station_callsign = station_callsign
        self._last_my_alert_time: float = 0
        self._last_regional_alert_time: float = 0
        self._last_first_heard_alert_time: float = 0
        self._last_es_alert_time: float = 0
        self._last_anomaly_alert_time: float = 0
        self._alert_history: List[Dict[str, Any]] = []
        self._my_band_open: bool = False
        self._regional_band_open: bool = False
        self._delivery_tasks: set = set()

    def _is_quiet_time(self) -> bool:
        """Check if current local time falls within the quiet window."""
        qs = self.config.quiet_start.strip()
        qe = self.config.quiet_end.strip()
        if not qs or not qe:
            return False
        try:
            now = datetime.now().strftime("%H:%M")
            if qs <= qe:
                # Same-day window, e.g. 08:00–18:00
                return qs <= now < qe
            else:
                # Overnight window, e.g. 22:00–08:00
                return now >= qs or now < qe
        except Exception:
            return False

    @staticmethod
    def _bearing_label(heading: Optional[float]) -> str:
        """Convert a numeric bearing to an 8-point compass label."""
        if heading is None:
            return "?"
        sectors = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
        return sectors[int(((heading % 360) + 22.5) // 45) % 8]

    def check_and_alert(self, prop_data: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Check propagation data against thresholds. Returns list of alert dicts."""
        if not self.config.enabled:
            return []

        if self._is_quiet_time():
            return []

        now = time.time()
        alerts: List[Dict[str, Any]] = []

        # --- MY STATION alert (direct-heard only) ---
        my_count = prop_data.get("my_stations_1h", 0)
        my_max_dist = prop_data.get("my_max_distance_km", 0)
        my_score = prop_data.get("my_score", 0)
        my_level = prop_data.get("my_level", "none")
        my_top_station = prop_data.get("my_top_station") or {}
        my_top_call = my_top_station.get("callsign")
        my_top_heading = my_top_station.get("heading")
        my_top_bearing = self._bearing_label(my_top_heading)
        my_top_line = ""
        if my_top_call:
            bearing_detail = my_top_bearing
            my_top_line = f"Top Direct Station: {my_top_call} bearing {bearing_detail}\n"
        near_hop_stations = prop_data.get("my_near_hop_stations") or []
        near_hop_lines = []
        for station in near_hop_stations[:5]:
            call = station.get("callsign")
            if not call:
                continue
            distance_km = station.get("distance_km") or 0
            heading = station.get("heading")
            bearing = self._bearing_label(heading)
            hop_count = station.get("hop_count", 0)
            if station.get("is_digipeater"):
                hop_label = "digipeater"
            elif station.get("via_digipeater"):
                hop_label = f"1 hop via {station['via_digipeater']}"
            else:
                hop_label = "direct" if hop_count == 0 else "1 hop"
            near_hop_lines.append(
                f"{call} {distance_km:.1f} km ({distance_km * 0.621371:.1f} mi) {bearing} {hop_label}"
            )
        near_hop_block = ""
        if near_hop_lines:
            near_hop_block = "Direct/1-Hop RF Stations:\n" + "\n".join(f"- {line}" for line in near_hop_lines) + "\n"

        my_meets = (
            my_count >= self.config.my_min_stations
            and my_max_dist >= self.config.my_min_distance_km
        )

        if not my_meets:
            self._my_band_open = False
        elif now - self._last_my_alert_time >= self.config.cooldown_seconds:
            was_open = self._my_band_open
            self._my_band_open = True
            self._last_my_alert_time = now
            label = "MY STATION Band Opening!" if not was_open else "MY STATION Band Still Open!"
            alerts.append({
                "type": "my_station_opening",
                "timestamp": now,
                "threshold": {
                    "stations": self.config.my_min_stations,
                    "distance_km": self.config.my_min_distance_km,
                },
                "rf_stations": my_count,
                "max_distance_km": round(my_max_dist, 1),
                "score": round(my_score, 1),
                "level": my_level,
                "top_station": my_top_call,
                "top_station_bearing": my_top_bearing,
                "top_station_heading": my_top_heading,
                "near_hop_stations": near_hop_stations[:5],
                "message": (
                    f"\U0001f6a8 {label}\n"
                    f"Station: {self.station_callsign}\n"
                    f"Direct Stations (1h): {my_count}\n"
                    f"Max Distance (Direct): {my_max_dist:.1f} km ({my_max_dist * 0.621371:.1f} mi)\n"
                    f"{my_top_line}"
                    f"{near_hop_block}"
                    f"My Station Propagation: {my_level.upper()} (Score: {my_score:.0f})"
                ),
            })

        # --- REGIONAL alert (RF heard via another digipeater) ---
        rf_count = prop_data.get("regional_stations_1h", prop_data.get("rf_stations_1h", 0))
        max_dist = prop_data.get("max_distance_km", 0)
        score = prop_data.get("score", 0)
        level = prop_data.get("level", "none")

        reg_meets = (
            rf_count >= self.config.regional_min_stations
            and max_dist >= self.config.regional_min_distance_km
        )

        if not reg_meets:
            self._regional_band_open = False
        elif now - self._last_regional_alert_time >= self.config.cooldown_seconds:
            was_open = self._regional_band_open
            self._regional_band_open = True
            self._last_regional_alert_time = now
            label = "Regional VHF Band Watch" if not was_open else "Regional VHF Band Still Open"
            alerts.append({
                "type": "regional_watch",
                "timestamp": now,
                "threshold": {
                    "stations": self.config.regional_min_stations,
                    "distance_km": self.config.regional_min_distance_km,
                },
                "rf_stations": rf_count,
                "max_distance_km": round(max_dist, 1),
                "score": round(score, 1),
                "level": level,
                "message": (
                    f"\U0001f50d {label}\n"
                    f"Station: {self.station_callsign}\n"
                    f"Relayed RF Stations (1h): {rf_count}\n"
                    f"Max Relayed Distance: {max_dist:.1f} km ({max_dist * 0.621371:.1f} mi)\n"
                    f"Regional Propagation: {level.upper()} (Score: {score:.0f})"
                ),
            })

        # Store history
        for alert in alerts:
            self._alert_history.append(alert)
        if len(self._alert_history) > 100:
            self._alert_history = self._alert_history[-100:]

        return alerts

    async def check_first_heard(self, callsign: str, distance_km: float, heading: Optional[float]):
        """Alert when a never-before-heard station appears on RF at distance."""
        if not self.config.enabled or self._is_quiet_time():
            return

        now = time.time()

        # Only alert for stations at meaningful distance
        if distance_km < 50:
            return

        # Cooldown: don't spam first-heard alerts
        if now - self._last_first_heard_alert_time < 300:  # 5 min cooldown
            return

        self._last_first_heard_alert_time = now

        bearing_str = self._bearing_label(heading)
        alert = {
            "type": "first_heard",
            "timestamp": now,
            "callsign": callsign,
            "distance_km": round(distance_km, 1),
            "heading": heading,
            "message": (
                f"\U0001f195 New Station Heard on RF!\n"
                f"Station: {self.station_callsign}\n"
                f"New Contact: {callsign}\n"
                f"Distance: {distance_km:.1f} km ({distance_km * 0.621371:.1f} mi)\n"
                f"Bearing: {bearing_str}"
            ),
        }

        self._alert_history.append(alert)
        if len(self._alert_history) > 100:
            self._alert_history = self._alert_history[-100:]

        self._deliver_in_background(alert)
        return alert

    async def check_anomaly(self, anomaly_data: Dict[str, Any]):
        """Alert when propagation anomaly is detected (conditions significantly above baseline)."""
        if not self.config.enabled or not self.config.anomaly_alert_enabled or self._is_quiet_time():
            return None

        now = time.time()
        anomaly_score = anomaly_data.get("anomaly_score", 0)
        anomaly_level = anomaly_data.get("anomaly_level", "normal")

        # Only alert on significant+ anomalies
        if anomaly_score < 1.5:
            return None

        if now - self._last_anomaly_alert_time < self.config.cooldown_seconds:
            return None

        self._last_anomaly_alert_time = now

        count_pct = anomaly_data.get("count_pct_above_avg", 0)
        dist_pct = anomaly_data.get("dist_pct_above_avg", 0)

        alert = {
            "type": "anomaly",
            "timestamp": now,
            "anomaly_score": anomaly_score,
            "anomaly_level": anomaly_level,
            "message": (
                f"\U0001f4c8 Propagation Anomaly Detected!\n"
                f"Station: {self.station_callsign}\n"
                f"Level: {anomaly_level.upper()} ({anomaly_score:.1f}\u03c3)\n"
                f"Stations: {count_pct:+.0f}% vs average\n"
                f"Distance: {dist_pct:+.0f}% vs average"
            ),
        }

        self._alert_history.append(alert)
        if len(self._alert_history) > 100:
            self._alert_history = self._alert_history[-100:]

        await self.send_alert(alert)
        return alert

    async def check_sporadic_e(self, es_data: Dict[str, Any]):
        """Alert when sporadic-E conditions are detected."""
        if not self.config.enabled or not self.config.sporadic_e_alert_enabled or self._is_quiet_time():
            return None

        now = time.time()
        es_level = es_data.get("es_level", "none")

        if es_level not in ("likely", "possible"):
            return None

        if now - self._last_es_alert_time < self.config.cooldown_seconds:
            return None

        self._last_es_alert_time = now

        candidates = es_data.get("candidates", [])
        top_calls = ", ".join(c["callsign"] for c in candidates[:3])
        max_dist = max((c["distance_km"] for c in candidates), default=0)

        alert = {
            "type": "sporadic_e",
            "timestamp": now,
            "es_level": es_level,
            "candidate_count": len(candidates),
            "max_distance_km": round(max_dist, 1),
            "message": (
                f"\u26a1 Possible Sporadic-E Event!\n"
                f"Station: {self.station_callsign}\n"
                f"Confidence: {es_level.upper()}\n"
                f"Candidates: {len(candidates)} station(s)\n"
                f"Max Distance: {max_dist:.1f} km ({max_dist * 0.621371:.1f} mi)\n"
                f"Top: {top_calls}"
            ),
        }

        self._alert_history.append(alert)
        if len(self._alert_history) > 100:
            self._alert_history = self._alert_history[-100:]

        await self.send_alert(alert)
        return alert

    async def send_alert(self, alert: Dict[str, Any], channels: Optional[List[str]] = None):
        """Send an alert through configured channels, optionally narrowed by feature."""
        tasks, missing = self._alert_channel_tasks(alert, channels)

        logger.info("send_alert called — requested channels=%s", channels or "band-opening defaults")

        for channel, message in missing:
            logger.warning("Alert %s channel skipped: %s", channel, message)

        if not tasks:
            logger.warning("Alert triggered but no notification channels are configured/enabled")
            return

        results = await asyncio.gather(*(task for _, task in tasks), return_exceptions=True)
        for channel, result in zip((channel for channel, _ in tasks), results):
            if isinstance(result, Exception):
                logger.error(f"Alert {channel} channel failed: {result}", exc_info=result)

    def _deliver_in_background(self, alert: Dict[str, Any]):
        """Send an alert without making the caller wait on outside services."""
        task = asyncio.create_task(self.send_alert(alert))
        self._delivery_tasks.add(task)
        task.add_done_callback(self._delivery_finished)

    def _delivery_finished(self, task: "asyncio.Task[None]"):
        self._delivery_tasks.discard(task)
        if task.cancelled():
            return
        error = task.exception()
        if error:
            logger.error("Alert delivery failed: %s", error, exc_info=error)

    async def send_test_alert(self) -> Dict[str, Any]:
        """Send a preformatted test alert to configured alert channels."""
        alert = {
            "type": "test",
            "timestamp": time.time(),
            "message": (
                "APRS PropView test alert.\n"
                "Your notification destination is configured and able to receive alerts."
            ),
        }
        tasks, missing = self._alert_channel_tasks(alert)
        results = [
            {"channel": channel, "ok": False, "message": message}
            for channel, message in missing
        ]

        if tasks:
            sent = await asyncio.gather(*(task for _, task in tasks), return_exceptions=True)
            for channel, result in zip((channel for channel, _ in tasks), sent):
                if isinstance(result, Exception):
                    results.append({"channel": channel, "ok": False, "message": str(result)})
                else:
                    results.append({"channel": channel, "ok": True, "message": "Sent"})

        return {
            "success": bool(results) and all(item["ok"] for item in results),
            "results": results,
        }

    def _alert_channel_tasks(
        self,
        alert: Dict[str, Any],
        channels: Optional[List[str]] = None,
    ) -> tuple[list[tuple[str, Any]], list[tuple[str, str]]]:
        tasks = []
        missing = []
        selected = {str(channel).strip().lower() for channel in channels} if channels is not None else None

        if (selected is None and self.config.discord_enabled) or (selected is not None and "discord" in selected):
            if self.config.discord_webhook_url:
                tasks.append(("discord", self._send_discord(alert)))
            else:
                missing.append(("discord", "Discord webhook URL is required."))

        if (selected is None and self.config.email_enabled) or (selected is not None and "email" in selected):
            if self.config.email_smtp_server and self.config.email_from and self.config.email_to:
                tasks.append(("email", self._send_email(alert)))
            else:
                missing.append(("email", "SMTP server, from address, and to address are required."))

        if (selected is None and self.config.sms_enabled) or (selected is not None and "sms" in selected):
            if self.config.email_smtp_server and self.config.email_from and self.config.sms_gateway_address:
                tasks.append(("sms", self._send_sms(alert)))
            else:
                missing.append(("sms", "SMTP server, from address, and SMS gateway address are required."))

        return tasks, missing

    def _alert_embed_title(self, alert: Dict[str, Any]) -> str:
        alert_type = alert.get("type")
        if alert_type == "test":
            return "\U0001f4e1 APRS PropView Test Alert"
        if alert_type == "my_station_opening":
            return "\U0001f6a8 MY STATION Band Opening!"
        if alert_type == "anomaly":
            return "\U0001f4c8 Propagation Anomaly Detected"
        if alert_type == "sporadic_e":
            return "\u26a1 Possible Sporadic-E Event"
        if alert_type == "watched_path":
            return "Watched VHF Path Opportunity"
        if alert_type == "weather_warning":
            return "\u26a0\ufe0f Weather Warning"
        if alert_type == "weather_watch":
            return "\U0001f325\ufe0f Weather Alert"
        if alert_type == "lightning_proximity":
            return "\u26a1 Nearby Lightning"
        if alert_type == "space_weather":
            return "NOAA Space Weather Context"
        return "\U0001f50d Regional VHF Band Watch"

    def _alert_embed_color(self, alert: Dict[str, Any]) -> int:
        alert_type = alert.get("type")
        if alert_type == "test":
            return 0x58A6FF
        if alert_type == "my_station_opening":
            return 0xFF6B35
        if alert_type == "anomaly":
            return 0xE63946
        if alert_type == "sporadic_e":
            return 0xF4A261
        if alert_type == "watched_path":
            return 0x3BA55D
        if alert_type == "weather_warning":
            return 0xFF3B30
        if alert_type == "weather_watch":
            return 0xFFB347
        if alert_type == "lightning_proximity":
            return 0x00D7FF
        if alert_type == "space_weather":
            return 0xBC8CFF
        return 0xFFA500

    def _alert_embed_fields(self, alert: Dict[str, Any]) -> list[Dict[str, Any]]:
        alert_type = alert.get("type")
        if alert_type == "my_station_opening":
            fields = [
                {"name": "RF Stations", "value": str(alert.get("rf_stations", 0)), "inline": True},
                {"name": "Max Distance", "value": f"{alert.get('max_distance_km', 0)} km", "inline": True},
                {"name": "Propagation", "value": f"{str(alert.get('level', 'none')).upper()} ({alert.get('score', 0)})", "inline": True},
            ]
            top_station = alert.get("top_station")
            if top_station:
                fields.append({
                    "name": "Top Direct Station",
                    "value": f"{top_station} bearing {alert.get('top_station_bearing', '?')}",
                    "inline": True,
                })
            near_hop = alert.get("near_hop_stations") or []
            if near_hop:
                values = []
                for station in near_hop[:5]:
                    distance_km = station.get("distance_km") or 0
                    if station.get("is_digipeater"):
                        hop_label = "digipeater"
                    elif station.get("via_digipeater"):
                        hop_label = f"1 hop via {station['via_digipeater']}"
                    else:
                        hop_label = "direct" if station.get("hop_count", 0) == 0 else "1 hop"
                    bearing = self._bearing_label(station.get("heading"))
                    values.append(
                        f"{station.get('callsign', '?')}: {distance_km:.1f} km {bearing} ({hop_label})"
                    )
                fields.append({
                    "name": "Direct/1-Hop RF Stations",
                    "value": "\n".join(values),
                    "inline": False,
                })
            return fields
        if alert_type == "regional_watch":
            return [
                {"name": "RF Stations", "value": str(alert.get("rf_stations", 0)), "inline": True},
                {"name": "Max Distance", "value": f"{alert.get('max_distance_km', 0)} km", "inline": True},
                {"name": "Propagation", "value": f"{str(alert.get('level', 'none')).upper()} ({alert.get('score', 0)})", "inline": True},
            ]
        if alert_type == "anomaly":
            return [
                {"name": "Level", "value": f"{str(alert.get('anomaly_level', 'normal')).upper()} ({alert.get('anomaly_score', 0):.1f}\u03c3)", "inline": True},
            ]
        if alert_type == "sporadic_e":
            return [
                {"name": "Confidence", "value": str(alert.get("es_level", "none")).upper(), "inline": True},
                {"name": "Candidates", "value": str(alert.get("candidate_count", 0)), "inline": True},
                {"name": "Max Distance", "value": f"{alert.get('max_distance_km', 0)} km", "inline": True},
            ]
        if alert_type == "watched_path":
            probes = alert.get("probes") or []
            fields = [
                {"name": "Target", "value": str(alert.get("callsign", "?")), "inline": True},
                {"name": "Band", "value": str(alert.get("band", "?")), "inline": True},
                {"name": "Confidence", "value": f"{str(alert.get('confidence', 'none')).upper()} ({alert.get('score', 0)})", "inline": True},
                {"name": "Path", "value": f"{alert.get('target_distance_km', 0)} km bearing {alert.get('target_heading', '?')} deg", "inline": True},
                {"name": "RF Probes", "value": str(alert.get("probe_count", 0)), "inline": True},
            ]
            if probes:
                fields.append({
                    "name": "Top Evidence",
                    "value": "\n".join(
                        f"{p.get('callsign', '?')}: {p.get('distance_km', 0)} km, {p.get('heading_diff', 0)} deg off, score {p.get('score', 0)}"
                        for p in probes[:5]
                    ),
                    "inline": False,
                })
            return fields
        return []

    async def _send_discord(self, alert: Dict[str, Any]):
        """Send alert to Discord webhook."""
        try:
            import urllib.request
            import ssl

            payload = json.dumps({
                "content": alert["message"],
                "embeds": [{
                    "title": self._alert_embed_title(alert),
                    "color": self._alert_embed_color(alert),
                    "fields": self._alert_embed_fields(alert),
                    "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(alert["timestamp"])),
                }],
            }).encode("utf-8")

            req = urllib.request.Request(
                self.config.discord_webhook_url,
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "User-Agent": "APRSPropView/1.0",
                },
                method="POST",
            )

            loop = asyncio.get_running_loop()
            ctx = ssl.create_default_context()
            await loop.run_in_executor(
                None,
                lambda: urllib.request.urlopen(req, context=ctx, timeout=10),
            )
            logger.info("Discord alert sent successfully")

        except Exception as e:
            logger.error(f"Discord alert failed: {e}", exc_info=True)
            raise

    async def _send_email(self, alert: Dict[str, Any]):
        """Send alert via email SMTP."""
        try:
            import smtplib
            from email.mime.text import MIMEText

            subject = (
                "APRS PropView \u2014 MY STATION Band Opening!" if alert.get("type") == "my_station_opening"
                else "APRS PropView \u2014 Watched VHF Path Opportunity" if alert.get("type") == "watched_path"
                else "APRS PropView \u2014 Test Alert" if alert.get("type") == "test"
                else f"APRS PropView \u2014 {alert.get('event', 'Weather Warning')}" if alert.get("type") == "weather_warning"
                else f"APRS PropView \u2014 {alert.get('event', 'Weather Alert')}" if alert.get("type") == "weather_watch"
                else "APRS PropView \u2014 Nearby Lightning" if alert.get("type") == "lightning_proximity"
                else "APRS PropView \u2014 NOAA Space Weather Context" if alert.get("type") == "space_weather"
                else "APRS PropView \u2014 Regional VHF Band Watch"
            )
            msg = MIMEText(alert["message"])
            msg["Subject"] = subject
            msg["From"] = self.config.email_from
            msg["To"] = self.config.email_to

            smtp_server = self.config.email_smtp_server
            smtp_port = self.config.email_smtp_port
            email_from = self.config.email_from
            email_pw = self.config.email_password

            loop = asyncio.get_running_loop()

            def _send():
                if smtp_port == 465:
                    with smtplib.SMTP_SSL(smtp_server, smtp_port, timeout=15) as server:
                        if email_pw:
                            server.login(email_from, email_pw)
                        server.send_message(msg)
                else:
                    with smtplib.SMTP(smtp_server, smtp_port, timeout=15) as server:
                        server.starttls()
                        if email_pw:
                            server.login(email_from, email_pw)
                        server.send_message(msg)

            await loop.run_in_executor(None, _send)
            logger.info(f"Email alert sent to {self.config.email_to}")

        except Exception as e:
            logger.error(f"Email alert failed: {e}", exc_info=True)
            raise

    async def _send_sms(self, alert: Dict[str, Any]):
        """Send SMS via email-to-SMS gateway."""
        try:
            import smtplib
            from email.mime.text import MIMEText

            sms_label = (
                "MY STATION BAND OPENING!" if alert.get("type") == "my_station_opening"
                else "WATCHED VHF PATH!" if alert.get("type") == "watched_path"
                else "REGIONAL VHF WATCH"
            )
            if alert.get("type") in {"my_station_opening", "regional_watch", "watched_path"}:
                sms_text = (
                    f"{sms_label} "
                    f"{alert.get('callsign', '')} "
                    f"Score:{alert.get('score', 0)} "
                    f"Conf:{str(alert.get('confidence', alert.get('level', 'none'))).upper()}"
                )
            else:
                sms_text = alert["message"]

            msg = MIMEText(sms_text)
            msg["Subject"] = ""
            msg["From"] = self.config.email_from
            msg["To"] = self.config.sms_gateway_address

            smtp_server = self.config.email_smtp_server
            smtp_port = self.config.email_smtp_port
            email_from = self.config.email_from
            email_pw = self.config.email_password

            loop = asyncio.get_running_loop()

            def _send():
                if smtp_port == 465:
                    with smtplib.SMTP_SSL(smtp_server, smtp_port, timeout=15) as server:
                        if email_pw:
                            server.login(email_from, email_pw)
                        server.send_message(msg)
                else:
                    with smtplib.SMTP(smtp_server, smtp_port, timeout=15) as server:
                        server.starttls()
                        if email_pw:
                            server.login(email_from, email_pw)
                        server.send_message(msg)

            await loop.run_in_executor(None, _send)
            logger.info(f"SMS alert sent to {self.config.sms_gateway_address}")

        except Exception as e:
            logger.error(f"SMS alert failed: {e}", exc_info=True)
            raise

    async def send_message_notification(self, msg: Dict[str, Any]):
        """Send notification when an APRS message is received for our station."""
        if not self.config.msg_notify_enabled:
            return
        if self._is_quiet_time():
            return

        from_call = msg.get("from", "???")
        text = msg.get("text", "")
        source = msg.get("source", "?")

        alert = self._message_notification_alert(msg)
        channel_tasks, missing = self._message_channel_tasks(alert, from_call, text, source)

        for channel, message in missing:
            logger.warning("Message notification %s channel skipped: %s", channel, message)

        if not channel_tasks:
            return

        results = await asyncio.gather(*(task for _, task in channel_tasks), return_exceptions=True)
        for channel, result in zip((channel for channel, _ in channel_tasks), results):
            if isinstance(result, Exception):
                logger.error("Message notification %s channel failed: %s", channel, result, exc_info=result)

    async def send_test_message_notification(self) -> Dict[str, Any]:
        """Send a preformatted test message notification to configured message channels."""
        msg = {
            "from": "TEST-1",
            "to": self.station_callsign or "N0CALL",
            "text": "APRS PropView test message notification.",
            "source": "test",
        }
        alert = self._message_notification_alert(msg)
        tasks, missing = self._message_channel_tasks(alert, msg["from"], msg["text"], msg["source"])
        results = [
            {"channel": channel, "ok": False, "message": message}
            for channel, message in missing
        ]

        if tasks:
            sent = await asyncio.gather(*(task for _, task in tasks), return_exceptions=True)
            for channel, result in zip((channel for channel, _ in tasks), sent):
                if isinstance(result, Exception):
                    results.append({"channel": channel, "ok": False, "message": str(result)})
                else:
                    results.append({"channel": channel, "ok": True, "message": "Sent"})

        return {
            "success": bool(results) and all(item["ok"] for item in results),
            "results": results,
        }

    def _message_notification_alert(self, msg: Dict[str, Any]) -> Dict[str, Any]:
        from_call = msg.get("from", "???")
        text = msg.get("text", "")
        source = msg.get("source", "?")
        return {
            "type": "message_received",
            "timestamp": time.time(),
            "message": (
                f"\U0001f4ac APRS Message Received\n"
                f"From: {from_call} ({source.upper()})\n"
                f"To: {self.station_callsign}\n"
                f"Message: {text}"
            ),
            "rf_stations": 0,
            "max_distance_km": 0,
            "score": 0,
            "level": "message",
        }

    def _message_channel_tasks(
        self,
        alert: Dict[str, Any],
        from_call: str,
        text: str,
        source: str,
    ) -> tuple[list[tuple[str, Any]], list[tuple[str, str]]]:
        tasks = []
        missing = []

        if self.config.msg_discord_enabled:
            if self.config.discord_webhook_url:
                tasks.append(("discord", self._send_discord_message(alert, from_call, text, source)))
            else:
                missing.append(("discord", "Discord webhook URL is required."))

        if self.config.msg_email_enabled:
            if self.config.email_smtp_server and self.config.email_from and self.config.email_to:
                tasks.append(("email", self._send_email(alert)))
            else:
                missing.append(("email", "SMTP server, from address, and to address are required."))

        if self.config.msg_sms_enabled:
            if self.config.email_smtp_server and self.config.email_from and self.config.sms_gateway_address:
                tasks.append(("sms", self._send_sms_message(from_call, text)))
            else:
                missing.append(("sms", "SMTP server, from address, and SMS gateway address are required."))

        return tasks, missing

    async def _send_discord_message(self, alert: Dict[str, Any], from_call: str, text: str, source: str):
        """Send incoming message notification to Discord."""
        try:
            import urllib.request
            import ssl

            payload = json.dumps({
                "content": alert["message"],
                "embeds": [{
                    "title": "\U0001f4ac APRS Message Received",
                    "color": 0x58A6FF,
                    "fields": [
                        {"name": "From", "value": from_call, "inline": True},
                        {"name": "Source", "value": source.upper(), "inline": True},
                        {"name": "Message", "value": text or "(empty)", "inline": False},
                    ],
                    "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(alert["timestamp"])),
                }],
            }).encode("utf-8")

            req = urllib.request.Request(
                self.config.discord_webhook_url,
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "User-Agent": "APRSPropView/1.0",
                },
                method="POST",
            )

            loop = asyncio.get_running_loop()
            ctx = ssl.create_default_context()
            await loop.run_in_executor(
                None,
                lambda: urllib.request.urlopen(req, context=ctx, timeout=10),
            )
            logger.info("Discord message notification sent")
        except Exception as e:
            logger.error(f"Discord message notification failed: {e}", exc_info=True)
            raise

    async def _send_sms_message(self, from_call: str, text: str):
        """Send incoming message notification via SMS."""
        try:
            import smtplib
            from email.mime.text import MIMEText

            sms_text = f"APRS MSG from {from_call}: {text}"[:160]

            msg = MIMEText(sms_text)
            msg["Subject"] = ""
            msg["From"] = self.config.email_from
            msg["To"] = self.config.sms_gateway_address

            smtp_server = self.config.email_smtp_server
            smtp_port = self.config.email_smtp_port
            email_from = self.config.email_from
            email_pw = self.config.email_password

            loop = asyncio.get_running_loop()

            def _send():
                if smtp_port == 465:
                    with smtplib.SMTP_SSL(smtp_server, smtp_port, timeout=15) as server:
                        if email_pw:
                            server.login(email_from, email_pw)
                        server.send_message(msg)
                else:
                    with smtplib.SMTP(smtp_server, smtp_port, timeout=15) as server:
                        server.starttls()
                        if email_pw:
                            server.login(email_from, email_pw)
                        server.send_message(msg)

            await loop.run_in_executor(None, _send)
            logger.info(f"SMS message notification sent to {self.config.sms_gateway_address}")
        except Exception as e:
            logger.error(f"SMS message notification failed: {e}", exc_info=True)
            raise

    def get_alert_history(self) -> List[Dict[str, Any]]:
        """Return recent alert history."""
        return list(reversed(self._alert_history))

    def record_alert(self, alert: Dict[str, Any]):
        """Record an externally-generated alert in the common history list."""
        self._alert_history.append(alert)
        if len(self._alert_history) > 100:
            self._alert_history = self._alert_history[-100:]

    def get_status(self) -> Dict[str, Any]:
        """Return current alert system status."""
        return {
            "enabled": self.config.enabled,
            "my_band_open": self._my_band_open,
            "regional_band_open": self._regional_band_open,
            "last_my_alert": self._last_my_alert_time,
            "last_regional_alert": self._last_regional_alert_time,
            "last_first_heard_alert": self._last_first_heard_alert_time,
            "last_anomaly_alert": self._last_anomaly_alert_time,
            "last_es_alert": self._last_es_alert_time,
            "alert_count": len(self._alert_history),
            "channels": {
                "discord": self.config.discord_enabled,
                "email": self.config.email_enabled,
                "sms": self.config.sms_enabled,
            },
            "alert_types": {
                "anomaly": self.config.anomaly_alert_enabled,
                "sporadic_e": self.config.sporadic_e_alert_enabled,
            },
            "thresholds": {
                "my_min_stations": self.config.my_min_stations,
                "my_min_distance_km": self.config.my_min_distance_km,
                "regional_min_stations": self.config.regional_min_stations,
                "regional_min_distance_km": self.config.regional_min_distance_km,
                "cooldown_seconds": self.config.cooldown_seconds,
            },
        }
