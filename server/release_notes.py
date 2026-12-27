"""Bundled release notes and per-installation update acknowledgement."""
import json
import logging
from pathlib import Path

from server.config_io import atomic_write

logger = logging.getLogger('propview.release')

RELEASES = {
    '1.15.1': [
        'The built-in modem remembers the saved RF transmit setting when reception restarts or channel-wait settings change.',
        'An audio underrun or oversized packet no longer disables subsequent transmissions. The transmit watchdog still stops stalled audio.',
        'The public dashboard now shows the RF connection state when individual port details are hidden.',
        'RF Ports settings and Help now remind operators to save and restart PropView after changing external serial or TCP ports.',
    ],
    '1.15.0': [
        'Replay a band opening or custom time range with a synchronized RF map and propagation graph.',
        'Export a short video with neon RF paths, your station callsign, and the replay timestamp.',
        'Open the same band-opening details from the live map, propagation meters, or alerts.',
        'See live PropView Modem input levels in RF Ports and independent Via RF and Via IS station observations.',
    ],
    '1.14.6': [
        'Map tile downloads now use the bundled CA certificates alongside system trust, with better logging when a download fails.',
    ],
    '1.14.5': [
        'External TNC connection status no longer counts the unused PropView Modem as a disconnected port.',
        'Contributor fixes improve APRS validation, digipeating, position encoding and APRS-IS connection recovery.',
        'Slow alerts and threshold recommendations no longer stall packet processing; unattended configuration and weather recovery are improved.',
        'Security hardening adds an inline-script-blocking CSP, per-address login and WebSocket fairness, and tile-proxy zoom limits.',
        'Fixed prototype-name callsign lookups and Settings navigation; updated deployment guidance. Thanks to @denmojo for PRs #31–#38.',
    ],
    '1.14.4': [
        'I apologize for another update so soon. Mandatory login complicated headless Pi setup and may not be needed for most users on trusted local networks.',
        'Settings → Security now offers optional User login, off by default without an existing password. Enable it to set a password in the browser.',
        'With login off, the UI stays unlocked and the User login button is hidden. Existing configured passwords retain protection until disabled in Settings.',
        'Enabling User login is recommended for unattended or public-facing instances.',
    ],
    '1.14.3': [
        'Personalize Appearance with a station/club label, logo preview, colors, density and dashboard ordering.',
        'Uptime now follows the server session across browser reloads and reconnects for desktop and mobile viewers.',
        'Security fixes remove ambiguous spot-reference regex matching and exception details from affected API responses.',
        'Updated user guides and bundled Help.',
    ],
    '1.14.2': ['Security audit and fixes. Updating is recommended for all users.',
               'Added a separate, optional Heard me map overlay for reported reception of your RF transmissions.'],
    '1.14.1': [
        '[FIX] APRS-IS to RF is controlled only in IGate settings; removed the duplicate modem option and its hidden veto.',
        '[FIX] IGate master/direction switches apply live; PropView Modem RF transmission must still be enabled.',
    ],
    '1.14.0': [
        '[NEW] Enhanced 132-lane Bell 202 receiver with one native receive engine and bounded memory; no reference decoder or bit repair runs in production.',
        '[NEW] Optional PropView Modem APRS-IS to RF gating, disabled by default and subject to existing IGate routing checks.',
        '[FIX] RF transmit and clear-channel controls are prominent and adjacent; removed the offline WAV test section from the modem window.',
        '[FIX] Setup guidance recognizes PropView Modem RX/TX; uptime shows days after 24 hours and the toolbar lock button includes Login.',
    ],
    '1.13.1': [
        'Fixed corrupted characters in toolbar icons, application text, Markdown guides and generated changelogs.',
        'Added explicit UTF-8 handling and encoding regression checks; rebuilt all platform packages.',
    ],
    '1.13.0': [
        'PropView Modem: RX/TX, millisecond transmit delay, serial/VOX PTT, diagnostics, WAV tests and saved startup settings.',
        'Web and mobile access on port 14501 across LAN and Tailscale, with operator-protected controls.',
        'Operator sessions, OTA activity spots, custom header icons, RF line controls and live digipeater fixes.',
        'Linux/Pi/macOS native builds, deployment support, updated documentation and the full changelog since v1.11.1.',
        'Modem setup: further testing is needed on Linux, Raspberry Pi and macOS.',
    ],
    '1.13.0-dev.11': [
        'Matched Lines button size to adjacent Appearance buttons.',
        'Moved operator session details into a compact lock-button popover below the map, with sign-in, extend and lock actions.',
        'Rewrote in-app help and full documentation from a shared current-feature user guide, including modem RX/TX, OTA spots, authentication, weather, mapping, integrations and troubleshooting.',
    ],
    '1.13.0-dev.10': [
        'Moved PropView Modem setup from the map toolbar to Settings RF Ports.',
        'Renamed the spot button and dialog to Send OTA Activity Spot.',
    ],
    '1.13.0-dev.9': [
        'Added saved Show RF lines toggle and expanded line controls inside Appearance. APRS-IS packet animations remain temporary. RF lines respect source, station and time filters.',
    ],
    '1.13.0-dev.8': [
        'Weather and lightning setup is now visible in Basic Settings under Alerts & Weather, including enable switches, location lookup and display options.',
    ],
    '1.13.0-dev.7': [
        'RF source health now shows Listening when the receiver is connected but no RF packets have been decoded this session, preserving Live and Stale packet freshness states.',
        'Moved Send APRS SPOT to the map toolbar beside the PropView Modem control.',
    ],
    '1.13.0-dev.6': [
        'Channel wait toggle now applies immediately and persists across restarts; the active mode is shown beside TX status.',
        'Saved modem RX and enabled TX setup now restore automatically on launch, matching saved audio interfaces by name and host API.',
        'Stop RX disables automatic reception startup; Stop TX disables automatic TX enable. Quitting preserves setup.',
    ],
    '1.13.0-dev.5': [
        'Added Wait for clear channel in modem transmit settings, enabled by default. Disable and apply to bypass carrier waiting for all modem transmissions.',
    ],
    '1.13.0-dev.4': [
        'PropView Modem connection and transmit changes now update dashboard RF status without a separate Settings RF port.',
        'Manual beacon readiness respects modem TX enable; source health recognizes modem reception.',
        'Carrier detection requires sustained tone evidence so short noise peaks do not hold the channel busy.',
    ],
    '1.13.0-dev.3': [
        'Operator passwords can now be 6-256 characters; existing passwords continue to work.',
        'Fixed the NOAA Minimum Kp field step so the default threshold of 5.00 is valid.',
        'Added original native AFSK transmit encoding, radio audio output selection, NOMIC/RTS/DTR/VOX PTT, and a manual RF test packet.',
        'Transmission defaults off each session, defers on a busy channel, and includes a stop control and bounded audio/PTT watchdog.',
    ],
    '1.13.0-dev.2': [
        'Added plain-language explanations of modem readings, audio levels, CRC failures, decoder lanes and processing counters inside the modem setup window.',
    ],
    '1.13.0-dev.1': [
        'Separate development installation, local data, port 14502 and disabled stable-channel updates.',
        'Original native 1200-baud soundcard decoder with live input levels, clipping and receive diagnostics.',
        'Decode recorded PCM WAV files and download a generated test recording without transmitting RF.',
        'Built-in receive-only modem; reception performance still requires real-radio testing.',
    ],
    '1.12.0': [
        'Public dashboards are read-only. Remote operator sessions protect settings, messages, manual transmissions and updates.',
        'Browsers opened by the host application sign in automatically, without unlocking any public viewers.',
        'Set or recover your operator password in a friendly window on the host computer, with no online account required.',
        'Remote sign-in lasts 15 minutes, 1 hour or 8 hours, with a countdown and Lock now control.',
        'The mobile map uses key-free OpenStreetMap tiles, including a locally styled dark theme.',
        'Radar visibility and loop/static controls are available below the main map.',
        'Updates show download progress and setup guidance, relaunch the application, and refresh the existing browser tab.',
        'Send APSPOT activation spots with editable operator callsigns, automatic formatting and routing, plus current-spot filters, test mode and service help.',
        'Fixed KISS frame escaping for channels 12 and 13.',
    ],
    '1.11.1': [
        'Preserved saved MQTT passwords when an unrelated settings save leaves the password field blank.',
        'Fixed Safari settings overlay controls and Windows weather HTTPS certificate handling.',
    ],
}


class ReleaseNotes:
    def __init__(self, path, version, existing_installation=False):
        self.path, self.version = Path(path), version
        try:
            state = json.loads(self.path.read_text(encoding='utf-8'))
            if not isinstance(state, dict):
                raise ValueError()
        except (OSError, ValueError):
            state = {}
        previous = state.get('version')
        full_changelog = (Path(__file__).resolve().parents[1] / 'static' / 'releases' / f'v{version}.html').exists()
        self.pending = bool(state.get('pending')) if previous == version else bool(full_changelog or previous or existing_installation)
        self._save()

    def _save(self):
        try:
            atomic_write(self.path, json.dumps({'version': self.version, 'pending': self.pending}))
            return True
        except OSError:
            logger.warning('Could not save release-notice state; the notice may reappear after restart.')
            return False

    def acknowledge(self, version):
        if version != self.version:
            return False
        previous = self.pending
        self.pending = False
        if not self._save():
            self.pending = previous
            return False
        return True

    def snapshot(self, operator=False):
        return {'version': self.version, 'changes': RELEASES.get(self.version, []),
                'changelog_url': f'/static/releases/v{self.version}.html' if (Path(__file__).resolve().parents[1] / 'static' / 'releases' / f'v{self.version}.html').exists() else None,
                'should_show': bool(operator and self.pending)}


def migrate_network_settings(config, config_path, version):
    """One-time migration of the former loopback/dev defaults for v1.13.0."""
    if not version.startswith('1.13.'):
        return
    path = Path(config_path)
    try:
        state = json.loads(path.with_name('release-state.json').read_text(encoding='utf-8'))
        if str(state.get('version', '')).startswith('1.13.'):
            return
    except (OSError, ValueError, AttributeError):
        pass
    changed = False
    if config.web.host in {'127.0.0.1', 'localhost', '::1'}:
        config.web.host = '0.0.0.0'
        changed = True
    if config.web.port == 14502:
        config.web.port = 14501
        changed = True
    if changed:
        config.save(path)
