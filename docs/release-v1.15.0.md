# APRS PropView v1.15.0

December 11, 2026

## Band-opening details

The live map shows a card with the phase, start time, and longest direct path during an opening. The card disappears when the opening ends. Open the same centered details from the card, either propagation meter, or **View opening** in a live or saved band-opening alert.

![Band-opening card on the live map](../static/img/docs/band-opening-live-map.png)

![Band-opening details with direct RF evidence and Replay opening](../static/img/docs/band-opening-details-centered.png)

## Propagation Replay

Select **Replay opening** in the event details or choose any time range up to 24 hours under **Propagation → Propagation Replay**. Scrub the synchronized map and graph. The map animates APRS symbols and the dashboard's neon RF paths, using known positions for digipeater hops. New band-opening alerts are retained across restarts within the configured history retention period.

![Synchronized RF Replay map and graph](../static/img/docs/propagation-replay-centered.png)

## Video export

Export a silent, 24-second map video at 960 × 540. A translucent banner shows the app name, your station callsign, and the advancing replay timestamp with its time zone. Export format depends on browser support.

![Exported map video frame with translucent station and timestamp banner](../static/img/docs/propagation-replay-banner.png)

## RF and APRS-IS station observations

Stations heard through both feeds show **Via RF / Via IS**. Each feed retains its own position, last-heard time, and expiry so a newer APRS-IS report preserves the earlier RF observation.

![Dual-source station reception badges](../static/img/docs/station-source-badges.png)

## PropView Modem

RF Ports now displays live input level, reception state, clipping status when detected, and the decoded-packet count. Modem naming and setup guidance are consistent across RF Ports, transmit controls, IGate, and the user guide. Further radio and audio-interface testing is still needed on Linux, Raspberry Pi, and macOS.

![Live input level and decoded-packet count in RF Ports](../static/img/docs/modem-input-meter.png)

Screenshots use sample traffic and audio. See the [full user guide](USER_GUIDE.md) for setup, retention, and replay controls.
