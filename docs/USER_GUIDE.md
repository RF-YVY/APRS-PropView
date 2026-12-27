# APRS PropView User Guide

Current version **1.15.1** covers the desktop dashboard, mobile companion, settings and PropView Modem.

Released December 26, 2026.

## Getting started

Install the application and launch it. User login is optional and off by default; no password is required to begin. Set your callsign, SSID, symbol and coordinates under **Settings → Station & Location**. Coordinates can be typed, picked on the map or supplied by the configured GPS source. Use your actual licensed station identity before transmitting.

Open **Settings → Radio & TNC → RF Ports** to configure an external TNC or the PropView Modem. APRS-IS is an independent internet feed; configure it in the same category if needed. Start with reception, verify the RF/APRS-IS indicators and packet list, then enable the transmit functions you intend to use. Weather and lightning require their own enable switches under **Alerts & Weather**; setting station coordinates alone does not enable them.

Settings offers **Show Advanced / Show Basic**, category navigation, search, collapsible sections, guided setup, connection diagnostics, operating-mode presets, a configuration-readiness summary and transmit-setting protection. Presets stage changes for review; save them to apply. Settings with a restart requirement identify it in the save feedback. Export a configuration backup before changing network or interface settings.

## Operator access and public viewing

Open **Settings → Security** to choose whether to require **User login**. It is off by default when no operator password has been configured. While off, the application stays unlocked and no User login button appears below the map. Anyone who can reach the application can change settings and use transmit controls. Enabling User login is recommended for unattended or public-facing instances; use HTTPS or a trusted private VPN for remote access.

Turn on **Enable User login** to set and confirm a password of **6–256 characters** directly in the browser. Cancel leaves login off. Saving enables protection immediately and signs in this browser for one hour; other browsers must sign in separately. This works with a headless Raspberry Pi over a remote browser, with no desktop or tray menu required. Security changes save immediately, independently of the main Settings Save button.

When enabled, the **User login** button below the map shows the current session and provides **Extend session / Operator sign in** and **Lock now**. Login sessions last 15 minutes, one hour or eight hours. Signed-in users can turn login off under **Settings → Security**, which unlocks access for all viewers. Existing configured passwords retain protection when upgrading.

For a forgotten password, use **Set/reset operator password** from the host tray or Start menu, or run `main.py --set-operator-password` with the same Linux account and deployment environment as the running application. This resets the password, enables login and revokes existing sessions. For the standard Pi service install:

```sh
cd /opt/aprs-propview
PROPVIEW_DATA_DIR=/opt/aprs-propview .venv/bin/python main.py --set-operator-password
```


## Dashboard, map and toolbars

The header shows station identity, direct and regional propagation evidence, RF/APRS-IS/browser connection indicators, Data source health and notifications. Theme controls change the UI separately from the map background. The sidebar contains RF stations, APRS-IS stations, packet history, propagation, analytics, operator messages/settings and About/Help. Collapse the sidebar for more map area.

The bottom map toolbar provides **Send OTA Activity Spot**, **View**, **Stations**, **Layers**, **Appearance** and, when User login is enabled, the User login lock button. The PropView Modem is configured in **Settings → Radio & TNC → RF Ports**, not from this toolbar.

- **View:** center on your station, enable the local scope/range rings, fit visible stations or create an APRS object. Auto-fit stops after manual map movement; enable it again to resume.
- **Stations:** show RF and APRS-IS sources, direct RF only, callsign labels and station-type filters. Station lists also filter age, distance, callsign, category and path, and offer sorting.
- **Layers:** use the available map overlays, radar visibility and loop/static controls, and the RF line-history time window. Weather layers also have provider and opacity settings.
- **Appearance:** map light/dark theme, tile caching, station symbol size and **Lines**. Lines is the same size as the adjacent buttons and expands its controls inside Appearance.

In **Appearance → Lines**, **Show RF lines** switches persistent RF paths on or off. Color can follow distance or use a custom color; weight, solid/dash/dot/dash-dot pattern and opacity adjust the drawing. **VHF Paths** independently controls watched-path lines. These preferences are saved in this browser, along with map position, zoom and filters.

Persistent paths describe RF reception only. Direct stations connect to your station; relayed stations follow known used digipeater positions. When a required digipeater position is missing, the path is suppressed rather than drawn as a direct contact. APRS-IS packet animations remain temporary and are not evidence that your radio heard the station. With only APRS-IS stations visible, no persistent RF paths are expected. The line time filter and source/type filters can also hide RF lines.

Click a station for position, distance, bearing, path, source, last-heard and available packet/weather information. Overlapping stations can spread out for selection. Ghosting fades old markers; expiry removes them. Direct-RF-only filtering excludes APRS-IS and relayed RF. Units, font, theme/skin, density, activity effects and dashboard-panel visibility are configurable. Club Display provides a presentation-oriented rotating display with its own layout options.

## Map sources and offline use

Default OpenStreetMap tiles work without a map API key on desktop and mobile. Optional custom/local tile sources have their own URL and attribution requirements; some providers require keys. A tile template needs the appropriate zoom/x/y placeholders. Cache the visible map area while online when planning offline use. Cached tiles and APRS reception do not provide offline weather, radar, internet APRS or other external feeds.

## External RF interfaces, digipeater and IGate

**Save your settings and restart APRS PropView** whenever you add, edit, enable, disable, or remove an external serial or TCP port. PropView opens enabled ports at startup. When switching to SoundModem, start its KISS TCP server, restart PropView, then open **Connection Diagnostics** and check that the SoundModem port shows **Connected**.

RF Ports supports multiple named serial and TCP interfaces. Serial KISS, TCP KISS and TCP AGWPE server ports are transmit-capable when enabled and connected; TNC2 monitor reception is receive-only. Select the TCP protocol that matches your server. Serial options include flow control and supported initialization profiles/commands. Select the correct COM device, speed or TCP endpoint and any receive-only restrictions. Names appear in packet/station information. TCP interfaces expose connection, error and retry information and reconnect automatically. A green browser connection only confirms the dashboard link, not a radio link.

Digipeater settings control whether received packets may be repeated, including path/deduplication behavior. IGate settings control RF-to-APRS-IS and optional APRS-IS-to-RF traffic, subject to route restrictions. Review paths and station settings before enabling these functions. A receive-only interface is never a transmit path. APRS-IS → RF is controlled only in Settings → Radio & TNC → IGate and is off by default. Enable the IGate and APRS-IS → RF there. The PropView Modem also needs its general Enable RF transmission switch on to transmit. There is no separate modem gating option.

The digipeater repeats only UI frames, and it won't repeat a packet whose path already holds 8 digipeaters.

Manual **Transmit Beacon** uses the selected RF, APRS-IS or combined route and requires a valid station position. Connected RF reception and RF transmit availability are separate: the modem can receive while TX is disabled. Scheduled beacon intervals and smart beaconing are station functions, independent of whether a browser is currently open.

**Modem setup:** further radio and hardware testing is needed on Linux, Raspberry Pi and macOS. Performance may vary by platform and audio interface.

## PropView Modem: reception

The enhanced 1200-baud Bell 202 receiver uses 132 decision and timing lanes in one native engine. Production does not run a comparison decoder or retry uncertain bits. Filtering, tone-balance hypotheses and adaptive timing improve reception on some signals; additional weak-signal recovery is not guaranteed. Windows, Linux/ARM64 and macOS share the same portable C++17 engine. Physical Raspberry Pi audio performance still needs hardware validation.


The built-in Bell 202 modem handles 1200-baud AFSK APRS. Open **Settings → Radio & TNC → RF Ports → Configure PropView Modem**. Select the radio's audio input and left/mono or right channel, then **Start receiving**. Use actual local receiver audio for operating the radio. Avoid microphone noise suppression, automatic gain processing, feedback and clipping. Open squelch is supported; ordinary receiver hiss should not count as an APRS carrier.

Successful RX setup is saved for automatic reception on subsequent application launches. Saved audio devices are matched by name and host API rather than assuming their numeric device IDs are unchanged. If a saved device is unavailable, startup reports an error instead of choosing an unrelated input or output. Refresh devices and reconfigure it. **Stop** reception disables RX automatic startup and stops TX. Closing the modem window leaves the backend operating; quitting releases the devices while preserving the configured startup choices.


The RF Ports section also shows a live input-level meter, reception state and decoded-packet count without opening the modem setup window. The meter indicates audio activity; the decoded count confirms successful packets.

![PropView Modem live input meter in RF Ports, shown with sample audio](../static/img/docs/modem-input-meter.png)

### Reading modem diagnostics

- **AFSK:** audio-frequency shift keying; APRS data switches between 1200 and 2200 Hz tones. **RX/TX** mean receive/transmit.
- **dBFS RMS / peak:** average and maximum digital audio level. Full scale is 1.0. Green level alone confirms audio is present, not that it contains decodable APRS.
- **CRC failures:** candidate frames failed the checksum and are discarded. Multiple decoder lanes try different timing/decision settings, so failures are not a count of unique lost packets. Some failures alongside successful reception are normal.
- **Clipped samples:** samples near full scale; a rising count suggests lowering input level. **Audio overflows** and **dropped blocks** indicate missing input data or queue pressure.
- **DSP milliseconds:** processing time for each 20 ms audio block. **Channel busy/clear** is the modem's tone/carrier estimate, independent of whether channel waiting is enabled.

## PropView Modem: transmission and NOMIC

Start reception first. In **Transmit setup**, explicitly select the soundcard output wired to the radio interface and the output channel. Choose RIGblaster NOMIC RTS, generic serial RTS, serial DTR or radio VOX. For NOMIC select its USB serial COM port and the soundcard output connected to it. The selected RTS line keys PTT and the unused DTR line is held low. VOX uses audio keying without a serial port. The NOMIC's USB/serial connection is not a substitute for selecting the audio output used by your wiring.

Set audio amplitude, TX delay/lead-in and tail, check **Enable RF transmission**, then **Apply transmit settings**. Initial defaults are amplitude 0.20, lead-in 300 ms and tail 50 ms. Amplitude adjusts audio, not transmitter power; set the radio's deviation using appropriate test equipment or another receiver. Lead-in allows radio/receiver settling. Tail sends closing flags before releasing serial PTT.

**Wait for clear channel** defaults on. Unchecking it applies immediately and saves across restarts; TX status shows **Channel wait OFF**. It bypasses carrier waiting for test packets, beacons, messages, spots and other permitted modem transmissions. Carrier diagnostics still display busy/clear. If waiting is on and busy persists, the packet can fail without keying. Check quiet-channel noise, hum, feedback and tone detection, or turn off the option when deliberately testing without carrier waiting.

**Send RF test packet** sends one identified APRS status packet without a digipeater path. Start with a dummy load and a second receiver. The modem cannot confirm over-the-air reception merely because audio/PTT completed. Successful TX setup restores the enabled transmit state at application launch; existing scheduled transmissions can then operate. **Stop TX / disable** aborts output, releases serial RTS/DTR and saves TX disabled. Locking a browser is not a radio stop control.

The transmit watchdog bounds audio/serial PTT to ten seconds per packet; VOX release also depends on the radio's own hang time. Output/serial failures disable TX until corrected and reapplied. Reception decoding pauses during local transmission and resynchronizes afterward. Verify operation with your actual radio/interface, including open squelch and long-running reception. Separate development settings, executable, port and data preserve stable v1.12.0.

## APRS-IS and packet interpretation

A station can have a separate observation in each feed. **Via RF / Via IS** means both feeds have seen that callsign. Each position and last-heard time follows its own source and expires independently. Use the RF station list and direct or digipeated indicators to inspect reception at your radio.

![Station list showing Via RF / Via IS source badges](../static/img/docs/station-source-badges.png)

Configure callsign, server, port, passcode and filter under **Radio & TNC → APRS-IS**. Unverified/read-only connections can receive; sending requires verification. If a server that has been sending its periodic comment lines goes silent for 120 seconds, PropView drops the connection and reconnects. Packets whose source, destination or path is not a valid address are dropped before tracking, gating or digipeating. Filter helpers support fixed station ranges, moving/my ranges and extra APRS-IS filter tokens. The packet list identifies RF versus internet source; internet reports must not be read as local radio propagation evidence.

## Messages, contacts and OTA activity spots

Operator Messages provides station conversations, sent/received history, acknowledgements, retries, route selection and contacts. Message retention and sibling-SSID reception are configurable. Select a usable route and review pending/retry states; sending is not the same as receiving an acknowledgement. Incoming-message notifications can use enabled local audio or external channels.

Click **Send OTA Activity Spot** below the map to use APSPOT. Choose POTA, SOTA, WWFF or SIOTA, then enter the activity's required reference, frequency in MHz, supported mode and any desired comment. The operator callsign is prefilled from the station callsign without its SSID and is editable for another operator on the activation. The application constructs and validates the service message; do not type packet delimiters or destination formatting into the fields. The configured station identity remains unchanged.

Expand **+ more options** for route selection, packet preview, a test spot without publishing, current-spot requests for POTA/SOTA/WWFF with supported filters/result count, and service-help requests with APRS/SMS/Winlink examples. These requests are sent over APRS; the form does not send SMS or Winlink mail itself. Automatic routing chooses usable RF first, otherwise verified APRS-IS, and does not duplicate a send onto another route after an attempted transmission. Replies appear in Messages. APSPOT registration and a working return path may be needed.

Service credit and current service instructions: [APSPOT by Josh, VK2MES](https://apspot.radio/) and [APSPOT getting started](https://apspot.radio/getting-started/).

## Beacons, reports, bulletins, objects and WXnow

Station settings control position beacons, symbol/comment, routing and interval. Smart beaconing selects intervals using GPS speed when configured. Status/DX reports can summarize activity or rotate configured messages, choose ordering and route, and issue configured weather-alert beacons with cooldowns. Preview controls show the generated packet before a test send.

Bulletins and APRS objects have enabled item lists, timing and RF/APRS-IS routing. Objects can also be created from the map and saved into the scheduled list. Use the symbol picker to select primary/alternate APRS symbols. The PHG calculator helps construct station power, antenna height, gain and directivity information for the station beacon. Saved/enabled lists can transmit without an open browser when their route is ready.

WXnow uses a local WXnow.txt file for current conditions and/or scheduled APRS weather packets, with file, route, path, position and preview/test settings. It expects the supported timestamp/weather-body format; stale or invalid files are reported. Optional online condition enrichment is separate from the file's sensor values. Weather beacons, object traffic and status reports share the available transmit interfaces.

## Propagation evidence and watched paths

**My Station** evaluates direct RF reception. **Regional** includes broader RF paths. APRS-IS alone does not raise local RF evidence. Counts, distance and time windows contribute to scores; confidence, freshness and direct/relayed distinctions matter more than the score alone. Evidence views explain their observations and distinguish no data, warming up, active observations and stale history.

Propagation and Analytics offer station/distance histories, longest paths, reliability/time-of-day and day-of-week patterns, heatmaps, bearing sectors, historical comparison, anomalies, first-heard stations, possible Sporadic-E, weather graphs and APRS weather-mesh context. Detection is an indication for investigation, not a guarantee of an opening. Data export supports analysis outside the application.

### Band-opening details

The desktop map shows a compact card while an opening is developing, confirmed, at peak, or fading. It shows the start time and longest direct path when one is available. The card disappears when the opening ends.

![Confirmed band-opening card at the lower right of the live map](../static/img/docs/band-opening-live-map.png)

Open the card, either propagation meter, or **View opening** on a live or saved band-opening alert. Live details let you switch between **My Station · Direct RF** and **Regional · All RF**. Alert details show the recorded scope and the thresholds when available. **Replay opening** opens the event window. Older alerts without recorded opening context use a window around the alert time.

![Centered band-opening detail window with RF evidence and Replay opening](../static/img/docs/band-opening-details-centered.png)

### Propagation Replay and video export

Open **Propagation → Propagation Replay** to choose a local date and time range of up to 24 hours. Use the timeline or click the graph to move the map and the regional maximum-distance graph together. Station icons pulse as observations arrive. Direct RF appears in red and known digipeater routes in amber. A relayed station can still appear when a hop position is missing.

![Replay window showing historical stations, RF paths, graph and timeline](../static/img/docs/propagation-replay-centered.png)

Select **Export video** to save a silent, 24-second, 960 × 540 clip. Browsers with WebM support use WebM, with MP4 available where the browser provides it. Keep the replay tab visible during export. The upper-left banner shows APRS PropView, your configured callsign, and the replay timestamp in the browser's time zone.

![Exported video frame with callsign and timestamp over neon RF paths](../static/img/docs/propagation-replay-banner.png)

Replay uses detailed RF history, which is retained for 30 days by default. Older records can use the configured receiver position if they predate historical receiver coordinates. New band-opening alerts survive restarts within the same retention period. When optional User login is enabled, sign in as an operator to load a replay. Screenshots use sample traffic.

Watched VHF paths use a callsign, coordinates or Maidenhead grid plus band, mode, frequency and confidence requirements. Bearing tolerance, probe count, target area, maximum age and cooldown govern evidence. Antenna heights, transmitter power and antenna gain add horizon/EIRP/capability context; they do not replace measured propagation evidence. Watched locations can also receive configured weather/lightning awareness within a radius. **VHF Paths** in Lines controls their map drawing independently of RF reception lines.

NOAA space weather adds Kp/context with optional threshold alerts. The default Minimum Kp is **5.00**, a valid value. Optional PSK Reporter reports at 50 MHz and above supply independent digital-mode context rather than pretending to be your RF reception. External feeds have their own freshness and availability.

### Heard me: outward reception paths

On the desktop, open **Layers → Heard me**. The mobile map also has a **Heard me** button. This optional overlay starts off, remembers its own on/off choice in the browser, and is independent of the received-path Lines/Paths controls.

Amber arrows point outward from your station. Solid paths indicate reported direct reception; dashed paths indicate reported relayed reception. Click a line for the receiving station, path, observation time and matched transmission count. Lines fade and expire after one hour; history is limited to the current application session. A route with missing hop positions is counted as awaiting positions and is not drawn across the gap.

Reports must match a recent successful RF transmission from your station. They can arrive as a digipeated copy on RF or through another IGate on APRS-IS. Internet-only packets, your own gateway uploads and private messages do not create paths. APRS-IS automatically watches your callsign and a bounded set of reporting stations while retaining your configured filters. Explicit exclusion filters still apply. It may take another station's position beacon before a route can be placed on the map.

APRS-IS suppresses duplicate packets, so this is an incomplete set of reported observations, not a coverage guarantee. Sending the same beacon directly to APRS-IS can obscure its RF return. A missing report does not mean nobody heard you, and an IGate at the end of a relayed path did not necessarily hear your station directly.

## Weather, radar, alerts and lightning

Open **Settings → Alerts & Weather → Weather**. The Weather section is visible in both Basic and Advanced Settings. Check **Weather Enabled**, enter a ZIP/ICAO location code and use **Lookup**, select the appropriate current-condition source, then **Save**. Station coordinates alone do not supply this separate weather location. Open-Meteo current conditions require no API key; optional providers can require their own credentials. WXnow can supply local current weather when configured.

Current conditions, wind, precipitation, forecast/ducting context and alerts are displayed when available and their banner/panel settings permit it. Radar visibility, animation versus static, opacity/provider/custom layers, satellite imagery and weather alert polygons have separate controls. The bottom map Layers menu provides radar show/hide and loop/static controls. Provider coverage and valid tile configuration affect availability.

Weather alerts support the configured provider, point or county/zone scope, ranges/groups and optional elevated polling triggers. NWS coverage is US-focused; optional Weatherbit needs its configured key. Weather alert symbols, notifications and APRS alert beaconing are independent options.

For lightning enable **Show Lightning On Map** and, if desired, **Show Lightning Info Card**. GOES GLM satellite selection can be automatic or explicit; history, opacity, stale interval and nearby-alert radius/cooldown are configurable. The card shows source, recent/retained flashes, nearest flash and feed age/error. A healthy feed can show zero nearby flashes; satellite lightning does not mean a ground strike at each plotted coordinate. Inspect Data source health before assuming a blank overlay is a display error.

## Alerts and notification delivery

Propagation thresholds, anomalies, first-heard events, Sporadic-E candidates, messages, weather and lightning can use their configured alert channels. Set cooldowns and quiet hours to reduce repeated notices. The Alert Tuning Helper estimates thresholds from local historical evidence. Watched-location and message channels have their own switches; a global delivery setting alone does not enable every alert type.

Local audio alerts support an output device and event-specific sound files. Discord webhooks, SMTP email and email-to-SMS gateways require working account/provider configuration. Availability of email-to-SMS delivery depends on the gateway. Header notifications retain useful in-app notices and can be cleared. Preview/test tools are available for the applicable settings.

## GPS, mobile, display and remote operation

GPS sources include browser/mobile geolocation, own APRS reports, NMEA serial/TCP/UDP, gpsd and any-supported-source mode. **LOCK** prevents live GPS from overwriting saved station coordinates; moving the displayed marker and saving coordinates are distinct choices. Smart beaconing can use received speed. Browser geolocation requires permission and browser-compatible secure/local access.

Open **/mobile** for the companion map, station, message, propagation and About views. It uses the no-key OSM map by default and can share browser GPS when authorized and configured. A remote phone needs its own operator session for privileged actions. Tailscale or another private VPN can connect the host and phone; use the host's configured port, not an assumed universal port.

Web/Display settings include listening host/port, browser selection or no automatic browser, UI/map appearance, unit system, fonts, marker aging, display density, visualization effects, dashboard panel visibility and Club Display. Browser UI preferences are local to that browser. Server settings and station configuration are shared by all viewers subject to authentication.

### Personalize Appearance

Open **Settings → Map & Display → Appearance** in either Basic or Advanced Settings. Changes here save immediately; you do not need to press Save Configuration.

- **Station or club name:** enter an optional label of up to 32 characters beside your callsign. Clear the field to remove it. This does not change your transmitted APRS callsign or station symbol.
- **Header icon:** use Choose File for a PNG, JPEG, WebP, GIF, BMP or ICO image, up to 10 MB and 25 million pixels. Simple club logos or callsign badges work best at this size. The preview and header update after saving; Restore default icon brings back the PropView logo. Invalid uploads preserve the previous image.
- **Colors and density:** choose brightness, a visual theme, an accent preset, and Comfortable, Compact or Wallboard density. The controls preview changes immediately. Map tiles are selected separately.
- **Dashboard visibility:** show or hide Weather, Lightning, Weather Alerts, Source Health, Watched Paths and Propagation Context. Hidden panels do not turn off their data sources or alert settings.
- **Propagation panel order:** use Move up / Move down to arrange cards and charts in the Propagation dashboard.
- **Dashboard tab order:** show or hide views and use Move up / Move down to reorder tabs. At least one view must remain visible; Settings and Help remain available. Restore default dashboard layout restores tab visibility/order and Propagation panel order without removing your name, logo, colors or density choices.

The name, colors, density, panel visibility and ordering are saved in this browser. Other browsers have their own display preferences. The uploaded logo is stored by the server and shared by all viewers, survives server restarts and requires operator access to change.

**Uptime** measures the running server application session. Reloading the page, closing/reopening the browser, signing in/out or reconnecting does not restart it. Desktop and mobile resynchronize from the same server counter, including public viewing. Closing and reopening the server application resets it. After 24 hours the display includes days.

## Source health and troubleshooting

**Data → Source Health** separates connection state from data age. RF **LISTENING** means a receiver is connected but no RF packet has been recorded this session; **LIVE** means recent RF data; **STALE** means old observations; **OFFLINE** means unavailable; **OFF** means disabled. Configured tile layers are not a guarantee every external tile request succeeded. Browser live-link state is separate from backend feed health.

- **Weather/lightning OFF:** enable their separate settings and save. If settings are missing, clear Settings search, open Alerts & Weather and expand Weather. Dashboard visibility can still hide a card.
- **Modem audio but no live decode:** verify input/channel/routing, avoid clipping or audio processing, and check the signal using modem diagnostics. Green audio does not establish APRS content.
- **Channel busy blocks TX:** inspect the active Channel wait ON/OFF status. Uncheck Wait for clear channel to bypass it immediately. Check the app version if the new control is missing.
- **RF connected but manual TX unavailable:** enable/apply modem TX or check external-interface receive-only restrictions. A position beacon also requires coordinates. APRS-IS sends require verification.
- **No persistent lines:** RF reception paths require RF stations and known hop positions. Enable Show RF lines, the RF source and a suitable time window. APRS-IS animations are intentionally temporary.
- **Modem startup error:** reconnect the saved radio audio/COM devices, refresh and reapply settings. The application does not choose an unrelated device silently.
- **Map tiles fail:** return to default OSM or check custom/local URL, required key, connectivity and attribution. Previously cached tiles only cover downloaded areas/zooms.
- **Remote changes denied:** sign in using the lock button in that browser. A different computer's local session does not grant access.
- **Messages/notifications missing:** check routes, verification, acknowledgements, retention, quiet hours, cooldowns and provider credentials. Use diagnostics without treating a browser connection as RF proof.

## Updates, data, backups and deployment

About/Help shows version/build, attribution, diagnostics, update information and guide links. **What's new** appears once after an application update and identifies the version and changes. Supported Windows setup releases can download an installer and show download/launch/reconnection progress. Quit or stop transmit before manually replacing a running development installation. Development builds do not automatically install stable-channel updates.

The default dashboard port is **14501**. Use the address configured for your installation. Use supported exports or stop the application before copying the data directory for a full backup. Back up credentials and the database separately from configuration exports.

Source, Windows installer/portable, Linux/Raspberry Pi service, Docker and macOS workflows are documented in README and the deployment guides. Run the development modem on supported audio/serial dependencies and verify device access for the account running it. A headless server does not gain browser GPS or radio audio merely because a dashboard is open remotely.

## MQTT, callbook and integration

MQTT publishes configured propagation, station, alert/event and Home Assistant discovery/state data. Set broker, port, topic prefix, credentials, device identity and watched callsigns. Keep Home Assistant discovery identifiers stable and verify a broker subscription when diagnosing delivery. MQTT configuration reconnects live when supported by the save feedback.

Callbook lookup supports configured QRZ/HamQTH credentials and provider selection. Integration availability, source health and credentials are independent of APRS packet reception. Configuration and analytics export/import support backups and external work; protect exported settings containing credentials. The HTTP dashboard/API remains subject to the same public/operator access rules.

## More information

Use **About/Help → Illustrated Quick Start** for the guided tour. The in-app guide and Full HTML Documentation are generated from this guide. Source-distribution companions provide [public-hosting details](PUBLIC_HOSTING.md), [modem test instructions](DEVELOPMENT_MODEM.md), [Linux/Raspberry Pi deployment](linux-raspberry-pi.md), and [Docker deployment](docker.md). License, trademarks and bundled third-party notices remain applicable; the modem is an original implementation, not GrayWolf or Dire Wolf source.

The map-toolbar lock button includes **Login**. Desktop and mobile uptime show **HH:MM:SS** for the first day and **DD:HH:MM:SS** after 24 hours.
